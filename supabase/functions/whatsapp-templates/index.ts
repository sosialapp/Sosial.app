// whatsapp-templates: the message templates of a WhatsApp number at Meta (p375).
//
// POST (user JWT), body.action:
//   refresh { channel_id }                                  → { ok } reads Meta's list again
//   save    { channel_id, draft, file?, template_id? }      → { ok, id } | { ok:false, error, at? }
//           Sends a new template, or a changed one, to Meta for approval.
//   delete  { channel_id, template_id }                     → { ok } | { ok:false, error }
// The page reads the result with whatsapp_templates_get.
//
// Secrets: META_APP_ID (or WHATSAPP_APP_ID), WHATSAPP_TESTERS or WHATSAPP_OPEN=1.

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { type OutFile, readOutFile } from "../_shared/chatFiles.ts";
import { whatsappError } from "../_shared/whatsappErrors.ts";
import { HEADER_FILES } from "../_shared/whatsappTemplates.ts";
import { type Deps, type GraphAnswer, type Known, refresh, remove, save } from "./templates.ts";

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
};
const GRAPH = "https://graph.facebook.com/v27.0";
const env = (...names: string[]) => names.map((n) => (Deno.env.get(n) ?? "").trim()).find(Boolean) ?? "";
const say = (body: unknown, status = 200) => Response.json(body, { status, headers: CORS });
const no = (error: string, at?: string) => say({ ok: false, error, ...(at ? { at } : {}) });
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function call(method: string, path: string, token: string, data?: unknown): Promise<GraphAnswer> {
  try {
    const r = await fetch(`${GRAPH}/${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(data ? { "Content-Type": "application/json" } : {}) },
      ...(data ? { body: JSON.stringify(data) } : {}),
      signal: AbortSignal.timeout(25_000),
    });
    const body = await r.json().catch(() => ({})) as Record<string, any>;
    return { ok: r.ok && !body.error, body };
  } catch {
    return { ok: false, body: { error: { code: -1, error_user_msg: "Nothing came back in time. Press Refresh to see if it arrived." } } };
  }
}

serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return say({ error: "POST only" }, 405);
  const url = env("SUPABASE_URL", "SB_URL");
  const anon = env("SUPABASE_ANON_KEY", "SB_PUBLISHABLE_KEY");
  const key = env("SUPABASE_SERVICE_ROLE_KEY", "SB_SECRET_KEY");
  if (!url || !anon || !key) return say({ error: "Function misconfigured." }, 500);

  const auth = req.headers.get("Authorization") ?? "";
  if (!auth.toLowerCase().startsWith("bearer ")) return say({ error: "Sign in first." }, 401);
  const { data: ud } = await createClient(url, anon, { global: { headers: { Authorization: auth } } }).auth.getUser();
  const user = ud?.user;
  if (!user) return say({ error: "Sign in first." }, 401);
  const body = await req.json().catch(() => null) as Record<string, unknown> | null;
  const action = String(body?.action ?? "");
  const channelId = String(body?.channel_id ?? "");
  const templateId = String(body?.template_id ?? "");
  if (!body || !UUID.test(channelId) || (templateId && !UUID.test(templateId))) return say({ error: "channel_id required." }, 400);
  if (!["refresh", "save", "delete"].includes(action)) return say({ error: "Unknown action." }, 400);

  const admin = createClient(url, key);
  const { data: found } = await admin.from("connected_channels")
    .select("id,workspace_id,status,metadata,channel_tokens(access_token_secret_id)")
    .eq("id", channelId).eq("provider", "whatsapp").maybeSingle();
  // deno-lint-ignore no-explicit-any
  const ch = found as any;
  if (!ch) return no("That number is not in this team any more.");
  const { data: mem } = await admin.from("workspace_members").select("role")
    .eq("workspace_id", ch.workspace_id).eq("user_id", user.id).eq("status", "active").maybeSingle();
  const role = (mem as { role?: string } | null)?.role;
  if (!role) return say({ error: "Not a member of this workspace." }, 403);
  const testers = env("WHATSAPP_TESTERS").toLowerCase().split(",").map((s: string) => s.trim()).filter(Boolean);
  const open = env("WHATSAPP_OPEN") === "1" || (!!user.email_confirmed_at && testers.includes((user.email ?? "").toLowerCase()));
  if (!open) return no("WhatsApp is not open yet. We will tell you when it is.");
  const [{ data: may }, { data: allowed }] = await Promise.all([
    admin.rpc("member_can_use_channel", { p_user: user.id, p_channel: ch.id }),
    admin.rpc("crm_allowed", { p_workspace: ch.workspace_id }),
  ]);
  if (may !== true) return no("You do not have access to this number.");
  if (allowed !== true) return no("WhatsApp is part of the Ultimate plan.");
  if (action !== "refresh" && role !== "owner" && role !== "admin") return no("Only owners and admins can change templates.");

  const waba = String(ch.metadata?.wabaId ?? "");
  const t = Array.isArray(ch.channel_tokens) ? ch.channel_tokens[0] : ch.channel_tokens;
  const { data: secret } = t?.access_token_secret_id ? await admin.rpc("vault_read_secret", { secret_id: t.access_token_secret_id }) : { data: null };
  const token = String(secret ?? "");
  if (ch.status !== "connected" || !token || !/^\d+$/.test(waba)) return no("This number is not connected. Connect it again on the WhatsApp page.");

  let old: Known | null = null;
  if (templateId) {
    const { data } = await admin.from("whatsapp_templates").select("meta_id,name,language,category,status,format,components,file")
      .eq("id", templateId).eq("workspace_id", ch.workspace_id).eq("waba_id", waba).maybeSingle();
    old = data as Known | null;
    if (!old) return no("This template is gone. Press Refresh.");
  }

  const deps: Deps = {
    now: () => Date.now(),
    graph: (method, path, data) => call(method, path, token, data),
    upload: async (file) => {
      const lost = { error: "The file did not arrive in Sosial. Add it again." };
      try {
        const s = await fetch(`${url}/functions/v1/media`, {
          method: "POST",
          headers: { Authorization: `Bearer ${key}`, apikey: anon, "Content-Type": "application/json" },
          body: JSON.stringify({ action: "sign", userId: user.id, expiresIn: 300, items: [{ bucket: "chat-files", path: file.path }] }),
          signal: AbortSignal.timeout(20_000),
        });
        const link = (await s.json().catch(() => null) as { urls?: string[] } | null)?.urls?.[0];
        const got = link ? await fetch(link, { signal: AbortSignal.timeout(60_000) }) : null;
        const bytes = got?.ok ? new Uint8Array(await got.arrayBuffer()) : null;
        if (!bytes?.byteLength) return lost;
        const max = HEADER_FILES[file.mime]?.max ?? 0;
        if (bytes.byteLength > max) return { error: `This file is too big. It can be up to ${max / 1024 / 1024} MB.` };
        const q = new URLSearchParams({ file_name: `example.${file.path.split(".").pop()}`, file_length: String(bytes.byteLength), file_type: file.mime });
        const start = await call("POST", `${env("WHATSAPP_APP_ID", "META_APP_ID")}/uploads?${q}`, token);
        const id = String(start.body?.id ?? "");
        const r = id
          ? await fetch(`${GRAPH}/${id}`, { method: "POST", headers: { Authorization: `OAuth ${token}`, file_offset: "0" }, body: bytes, signal: AbortSignal.timeout(60_000) })
          : null;
        const handle = String((await r?.json().catch(() => null) as { h?: string } | null)?.h ?? "");
        if (handle) return { handle };
        console.error(`whatsapp-templates: Meta did not take a file (${start.body?.error?.code ?? r?.status ?? "?"})`);
        return { error: start.body?.error ? whatsappError(Number(start.body.error.code), String(start.body.error.message ?? "")) : "Meta did not take this file. Try another one." };
      } catch {
        return { error: "The file could not be sent to Meta. Try again." };
      }
    },
    sync: async (rows, before) => {
      const { error } = await admin.rpc("whatsapp_templates_sync", { p_workspace: ch.workspace_id, p_waba: waba, p_rows: rows, p_before: before });
      if (error) throw new Error(error.message);
    },
    keep: async (metaId, file, isNew) => {
      const { data } = await admin.from("whatsapp_templates").update({ file, ...(isNew ? { created_by: user.id } : {}) })
        .eq("workspace_id", ch.workspace_id).eq("waba_id", waba).eq("meta_id", metaId).select("id").maybeSingle();
      return (data as { id?: string } | null)?.id ?? null;
    },
  };

  try {
    if (action === "refresh") return say(await refresh(deps, waba));
    if (action === "delete") return old ? say(await remove(deps, waba, old)) : no("Choose a template first.");
    let file: OutFile | null = null;
    if (body.file) {
      const f = readOutFile(body.file, ch.workspace_id, ch.id);
      if (typeof f === "string") return no(f, "header");
      const fits = HEADER_FILES[f.mime];
      if (!fits) return no("Use a JPG or PNG photo, an MP4 video or a PDF.", "header");
      if (f.size > fits.max) return no(`This file is too big. It can be up to ${fits.max / 1024 / 1024} MB.`, "header");
      file = f;
    }
    return say(await save(deps, waba, body.draft, file, old));
  } catch (e) {
    console.error(`whatsapp-templates: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
    return no("Something went wrong. Press Refresh to see where things stand.");
  }
});

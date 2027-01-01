// whatsapp-connect: connect a WhatsApp Business number (p364).
//
// POST (user JWT), body.action:
//   start   { workspace_id }                → { ok, app_id, config_id, version } | { ok:false, error }
//           Checks the plan, the role and the number limit before Meta's window opens.
//   finish  { workspace_id, code | ticket, waba_id?, phone_number_id?, channel_id?, zone? }
//           or key + waba_id instead of code: a system user key, testers only, for a
//           number in the business that owns our Meta app
//           → { ok, id, name, phone } | { ok:false, error } | { ok:false, choose, ticket }
//   history { workspace_id, channel_id }    → { ok } | { ok:false, error } asks Meta for the older chats again
//   check   { workspace_id, channel_id }    → { ok } looks at the card, verification and health again
//
// Secrets: META_APP_ID, META_APP_SECRET (or WHATSAPP_APP_ID / WHATSAPP_APP_SECRET
// for a separate Meta app), WHATSAPP_CONFIG_ID (the Facebook Login for Business
// configuration for Embedded Signup), WHATSAPP_TESTERS (emails, comma separated)
// or WHATSAPP_OPEN=1.

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { askHistory, connect, type Deps, type GraphAnswer } from "./connect.ts";

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
};
const VERSION = "v27.0";
const GRAPH = `https://graph.facebook.com/${VERSION}`;
const env = (...names: string[]) => names.map((n) => (Deno.env.get(n) ?? "").trim()).find(Boolean) ?? "";
const say = (body: unknown, status = 200) => Response.json(body, { status, headers: CORS });
const no = (error: string) => say({ ok: false, error });
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function call(method: string, url: string, token: string, data?: unknown): Promise<GraphAnswer> {
  try {
    const r = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(data ? { "Content-Type": "application/json" } : {}) },
      ...(data ? { body: JSON.stringify(data) } : {}),
      signal: AbortSignal.timeout(20_000),
    });
    const body = await r.json().catch(() => ({}));
    return { ok: r.ok && !(body as { error?: unknown }).error, body: body as Record<string, any> };
  } catch {
    return { ok: false, body: { error: { code: -1, message: "Meta did not answer. Try again in a minute." } } };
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
  if (!body) return say({ error: "Body must be JSON." }, 400);
  const ws = String(body.workspace_id ?? "");
  const action = String(body.action ?? "");
  const channelId = String(body.channel_id ?? "");
  if (!UUID.test(ws) || (channelId && !UUID.test(channelId))) return say({ error: "workspace_id required." }, 400);

  const admin = createClient(url, key);
  const { data: mem } = await admin.from("workspace_members").select("role")
    .eq("workspace_id", ws).eq("user_id", user.id).eq("status", "active").maybeSingle();
  const role = (mem as { role?: string } | null)?.role;
  if (!role) return say({ error: "Not a member of this workspace." }, 403);

  // The number being connected again, or checked.
  type Known = { id: string; external_id: string } | null;
  let known: Known = null;
  if (channelId) {
    const { data } = await admin.from("connected_channels").select("id,external_id")
      .eq("id", channelId).eq("workspace_id", ws).eq("provider", "whatsapp").maybeSingle();
    known = data as Known;
    if (!known) return no("That number is not in this team any more.");
  }

  if (action === "check") {
    if (!known) return no("Choose a number first.");
    const { data: may } = await admin.rpc("member_can_use_channel", { p_user: user.id, p_channel: known.id });
    if (may !== true) return no("You do not have access to this number.");
    const { error } = await admin.from("job_queue").upsert({
      kind: "whatsapp_check",
      payload: { channel_id: known.id },
      run_at: new Date().toISOString(),
      idempotency_key: `whatsapp_check:${known.id}:now:${Math.floor(Date.now() / 20_000)}`,
    }, { onConflict: "idempotency_key", ignoreDuplicates: true });
    return error ? no("Could not check right now. Try again.") : say({ ok: true });
  }
  if (action !== "start" && action !== "finish" && action !== "history") return say({ error: "Unknown action." }, 400);

  if (role !== "owner" && role !== "admin") return no("Only owners and admins can connect a number.");
  const appId = env("WHATSAPP_APP_ID", "META_APP_ID");
  const secret = env("WHATSAPP_APP_SECRET", "META_APP_SECRET");
  const configId = env("WHATSAPP_CONFIG_ID");
  const testers = env("WHATSAPP_TESTERS").toLowerCase().split(",").map((s: string) => s.trim()).filter(Boolean);
  const tester = !!user.email_confirmed_at && testers.includes((user.email ?? "").toLowerCase());
  // Only the first one is us and can add a number of the business that owns our
  // Meta app. The others, like Meta's reviewer, get the way customers get.
  const ours = tester && testers[0] === (user.email ?? "").toLowerCase();
  const open = env("WHATSAPP_OPEN") === "1" || tester;
  if (!appId || !secret || !configId || !open) return no("WhatsApp is not open yet. We will tell you when it is.");

  const [{ data: allowed }, { data: limit }, { data: used }] = await Promise.all([
    admin.rpc("crm_allowed", { p_workspace: ws }),
    admin.rpc("workspace_limit", { p_workspace_id: ws, p_key: "whatsapp_numbers" }),
    admin.rpc("whatsapp_numbers_used", { p_workspace: ws, p_skip: known?.id ?? null }),
  ]);
  if (allowed !== true) return no("WhatsApp is part of the Ultimate plan.");
  if (action === "history") {
    if (!known) return no("Choose a number first.");
    const { data } = await admin.from("connected_channels").select("status,metadata,channel_tokens(access_token_secret_id)").eq("id", known.id).maybeSingle();
    // deno-lint-ignore no-explicit-any
    const ch = data as any;
    if (ch?.metadata?.waOnPhone !== true) return no("This number is not on the WhatsApp Business app, so it has no older chats to share.");
    if (["waiting", "importing", "done"].includes(ch.metadata.waHistory)) return no("Meta already took this. The older chats come in by themselves.");
    const t = Array.isArray(ch.channel_tokens) ? ch.channel_tokens[0] : ch.channel_tokens;
    const { data: login } = t?.access_token_secret_id ? await admin.rpc("vault_read_secret", { secret_id: t.access_token_secret_id }) : { data: null };
    if (ch.status !== "connected" || !login) return no("This number is not connected. Connect it again.");
    const got = await askHistory({ graph: (method, path, token, body) => call(method, `${GRAPH}/${path}`, token, body) }, known.external_id, String(login));
    if (!got.ok) console.error(`whatsapp-connect: older chats refused (${got.code})`);
    // Read again: the first chats can land while Meta is still answering.
    const { data: now } = await admin.from("connected_channels").select("metadata").eq("id", known.id).maybeSingle();
    const meta = (now as { metadata?: Record<string, unknown> } | null)?.metadata ?? {};
    if (!["importing", "done"].includes(String(meta.waHistory))) {
      await admin.from("connected_channels").update({ metadata: { ...meta, waHistory: got.ok ? "waiting" : "failed" } }).eq("id", known.id);
    }
    return got.ok ? say({ ok: true }) : no(got.error);
  }
  if (!known && typeof limit === "number" && Number(used ?? 0) >= limit) {
    return no(`Your plan includes ${limit} WhatsApp ${limit === 1 ? "number" : "numbers"} and ${limit === 1 ? "it is" : "they are"} in use. Disconnect one to add another.`);
  }
  if (action === "start") return say({ ok: true, app_id: appId, config_id: configId, version: VERSION, own: ours });
  const own = typeof body.key === "string" ? body.key.trim() : "";
  if (own && (!ours || !/^[A-Za-z0-9_-]{40,1000}$/.test(own))) return no("This does not look like a key from Meta. Copy the whole key.");

  const deps: Deps = {
    now: () => Date.now(),
    appId,
    graph: (method, path, token, data) => call(method, `${GRAPH}/${path}`, token === "app" ? `${appId}|${secret}` : token, data),
    exchange: async (code) => {
      const q = new URLSearchParams({ client_id: appId, client_secret: secret, code });
      const r = await call("GET", `${GRAPH}/oauth/access_token?${q}`, `${appId}|${secret}`);
      const token = r.ok ? String(r.body.access_token ?? "") : "";
      if (!token) {
        console.error(`whatsapp-connect: code refused (${r.body?.error?.code ?? "?"}/${r.body?.error?.error_subcode ?? "?"})`);
        return { error: "Meta did not accept the sign-in. It is only good for 5 minutes. Press Connect and do it once more." };
      }
      return { token, expiresIn: Number(r.body.expires_in) || null };
    },
    hold: async (value) => {
      const { data, error } = await admin.rpc("vault_create_secret", {
        secret: JSON.stringify(value),
        secret_name: `wa-pending/${crypto.randomUUID()}`,
        secret_description: "WhatsApp login waiting for a number to be picked",
      });
      if (error || !data) throw new Error("could not keep the login");
      return String(data);
    },
    take: async (id) => {
      if (!UUID.test(id)) return null;
      const { data } = await admin.rpc("vault_read_secret", { secret_id: id });
      try {
        const v = JSON.parse(String(data ?? ""));
        // Any other secret in the vault is not ours to read or delete.
        if (!v || typeof v !== "object" || !v.who || !v.token || !Array.isArray(v.wabas) || v.who !== `${user.id}:${ws}`) return null;
        await admin.rpc("vault_delete_secret", { secret_id: id });
        return v;
      } catch {
        return null;
      }
    },
    pin: async (phoneId) => {
      const enc = new TextEncoder();
      const k = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      const s = new DataView(await crypto.subtle.sign("HMAC", k, enc.encode(`whatsapp-pin:${phoneId}`)));
      return String(s.getUint32(0) % 1_000_000).padStart(6, "0");
    },
    save: async (channel) => {
      const r = await fetch(`${url}/functions/v1/import-channel-token`, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, apikey: anon, "Content-Type": "application/json" },
        body: JSON.stringify({ workspace_id: ws, provider: "whatsapp", ...channel }),
        signal: AbortSignal.timeout(30_000),
      }).catch(() => null);
      const j = await r?.json().catch(() => null) as { channel_id?: string; error?: string } | null;
      if (r?.ok && j?.channel_id) return { id: j.channel_id };
      return { error: j?.error ?? "Could not save the number. Try again." };
    },
    mark: async (id, patch) => {
      const set: Record<string, unknown> = {};
      if (patch.error) Object.assign(set, { status: "error", last_error: patch.error });
      if (patch.metadata) {
        const { data } = await admin.from("connected_channels").select("metadata").eq("id", id).maybeSingle();
        set.metadata = { ...((data as { metadata?: Record<string, unknown> } | null)?.metadata ?? {}), ...patch.metadata };
      }
      await admin.from("connected_channels").update(set).eq("id", id);
    },
  };

  try {
    const got = await connect(deps, {
      who: `${user.id}:${ws}`,
      code: typeof body.code === "string" ? body.code : undefined,
      ticket: typeof body.ticket === "string" ? body.ticket : undefined,
      key: own || undefined,
      wabaId: String(body.waba_id ?? "").trim(),
      phoneId: String(body.phone_number_id ?? ""),
      expect: known?.external_id,
      zone: typeof body.zone === "string" && /^[\w+/-]{1,60}$/.test(body.zone) ? body.zone : undefined,
    });
    return say(got);
  } catch (e) {
    console.error(`whatsapp-connect: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
    return no("Something went wrong while connecting. Try again.");
  }
});

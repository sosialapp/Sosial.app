// whatsapp-webhook: WhatsApp messages, delivery marks, phone sync and account
// news from Meta into the inbox (p364), and what Meta decided about templates (p375).
//
// GET  ?hub.mode=subscribe&hub.verify_token=...&hub.challenge=... → the challenge
// POST signed with X-Hub-Signature-256 → 200 "ok" once everything is stored
//
// Meta keeps no copy we could read later, so an answer other than 200 is given
// only when storing failed: Meta then sends the same update again for days,
// and storing it twice changes nothing.
//
// Secrets: META_APP_SECRET (or WHATSAPP_APP_SECRET for a separate Meta app),
// WHATSAPP_VERIFY_TOKEN (or META_WEBHOOK_VERIFY_TOKEN).

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { parse } from "./parse.ts";

const enc = new TextEncoder();
const env = (...names: string[]) => names.map((n) => (Deno.env.get(n) ?? "").trim()).find(Boolean) ?? "";

function text(body: string, status = 200): Response {
  return new Response(body, { status, headers: { "Content-Type": "text/plain" } });
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function signed(raw: Uint8Array, header: string | null, secret: string): Promise<boolean> {
  if (!header?.startsWith("sha256=") || !secret) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, raw));
  return sameText(`sha256=${Array.from(sig).map((b) => b.toString(16).padStart(2, "0")).join("")}`, header);
}

serve(async (req: Request): Promise<Response> => {
  if (req.method === "GET") {
    const q = new URL(req.url).searchParams;
    const want = env("WHATSAPP_VERIFY_TOKEN", "META_WEBHOOK_VERIFY_TOKEN");
    if (want && q.get("hub.mode") === "subscribe" && sameText(q.get("hub.verify_token") ?? "", want)) {
      return text(q.get("hub.challenge") ?? "");
    }
    return text("forbidden", 403);
  }
  if (req.method !== "POST") return text("method not allowed", 405);

  const raw = new Uint8Array(await req.arrayBuffer());
  if (!(await signed(raw, req.headers.get("X-Hub-Signature-256"), env("WHATSAPP_APP_SECRET", "META_APP_SECRET")))) {
    return text("bad signature", 401);
  }
  const url = env("SUPABASE_URL", "SB_URL");
  const key = env("SUPABASE_SERVICE_ROLE_KEY", "SB_SECRET_KEY");
  if (!url || !key) return text("not set up", 500);

  let got: ReturnType<typeof parse>;
  try {
    // Template ids are numbers too long for JavaScript: read them as text.
    got = parse(JSON.parse(new TextDecoder().decode(raw).replace(/("message_template_id"\s*:\s*)(\d+)/g, '$1"$2"')));
  } catch (e) {
    // Asking for the same broken update again would not help.
    console.error(`whatsapp-webhook: unreadable update (${String((e as Error)?.message ?? e).slice(0, 160)})`);
    return text("ok");
  }

  const admin = createClient(url, key);
  let failed = false;
  const call = async (fn: string, args: Record<string, unknown>, many = false): Promise<void> => {
    const { error } = await admin.rpc(fn, args);
    if (!error || many) return error ? Promise.reject(error) : undefined;
    // Data the database can never take: skip it instead of asking for it all week.
    const hopeless = /^(22|23)/.test(String(error.code ?? ""));
    if (!hopeless) failed = true;
    console.error(`whatsapp-webhook: ${fn} failed${hopeless ? ", skipped" : ""}: ${error.code ?? ""} ${String(error.message).slice(0, 200)}`);
  };
  // One bad row must not hold back the others: try them one by one.
  const each = async (fn: string, args: Record<string, unknown>, list: string, rows: unknown[]) => {
    if (rows.length < 2) return await call(fn, args);
    try {
      await call(fn, args, true);
    } catch {
      for (const row of rows) await call(fn, { ...args, [list]: [row] });
    }
  };
  for (const a of got.accounts) await call("whatsapp_account_state", { p_waba: a.waba, p_reason: a.reason });
  for (const t of got.templates) await call("whatsapp_template_event", { p_waba: t.waba, p_event: t.event });
  for (const c of got.choices) {
    await call("whatsapp_promo_choice", { p_phone: c.phone, p_ids: c.ids, p_value: c.value, ...(c.at ? { p_at: new Date(c.at * 1000).toISOString() } : {}) });
  }
  for (const b of got.live) await each("whatsapp_ingest", { p_phone: b.phone, p_rows: b.rows }, "p_rows", b.rows);
  for (const i of got.imports) {
    await each("whatsapp_import", { p_phone: i.phone, p_threads: i.threads, p_progress: i.progress }, "p_threads", i.threads);
  }
  for (const h of got.history) await call("whatsapp_history_state", { p_phone: h.phone, p_state: h.state });
  return failed ? text("try again", 500) : text("ok");
});

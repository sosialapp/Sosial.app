// meta-webhook - Meta (Facebook Page + Instagram Login + Threads) webhook
// receiver.
//
// GET  ?hub.mode=subscribe&hub.verify_token=...&hub.challenge=...
//      echoes the challenge when the token matches Sosial's global verify token
//      or a BYO PAYG app's per-app verify token.
// POST signed with X-Hub-Signature-256 (HMAC-SHA256 of the raw body with the
//      Meta app secret, or the customer's BYO Instagram/Threads app secret)
//      queues a per-channel sync. The worker does the provider reads/writes,
//      so this endpoint never touches channel tokens and stays fast.

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const enc = new TextEncoder();
const WEBHOOK_WINDOW_MS = 15_000;
const SECRET_CACHE_MS = 30_000;
const secretCache = new Map<string, { at: number; secrets: string[] }>();

function text(body: string, status = 200): Response {
  return new Response(body, { status, headers: { "Content-Type": "text/plain" } });
}

async function validSignature(raw: string, header: string | null, secret: string): Promise<boolean> {
  if (!header || !header.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(raw)));
  const expected = `sha256=${Array.from(digest).map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  if (expected.length !== header.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ header.charCodeAt(i);
  return diff === 0;
}

async function vaultSecret(admin: any, secretId: string): Promise<string> {
  try {
    const { data, error } = await admin.rpc("vault_read_secret", { secret_id: secretId });
    if (error || typeof data !== "string") return "";
    return data;
  } catch {
    return "";
  }
}

/** BYO app secrets, cached briefly so webhook bursts do not hit Vault per event. */
async function byoSecrets(admin: any, provider: string, appIdParam: string): Promise<string[]> {
  if (!admin) return [];
  const cacheKey = appIdParam ? `app:${appIdParam}` : `provider:${provider}`;
  const hit = secretCache.get(cacheKey);
  if (hit && Date.now() - hit.at < SECRET_CACHE_MS) return hit.secrets;
  let out: string[] = [];
  try {
    if (appIdParam) {
      const { data } = await admin
        .from("api_oauth_apps")
        .select("client_secret_secret_id")
        .eq("id", appIdParam)
        .maybeSingle();
      const sid = String((data as { client_secret_secret_id?: string } | null)?.client_secret_secret_id ?? "");
      if (sid) {
        const s = await vaultSecret(admin, sid);
        if (s) out = [s];
      }
    } else if (provider === "instagram" || provider === "threads" || provider === "facebook") {
      const { data } = await admin
        .from("api_oauth_apps")
        .select("client_secret_secret_id")
        .eq("provider", provider)
        .not("client_secret_secret_id", "is", null)
        .limit(100);
      const ids = ((data ?? []) as { client_secret_secret_id: string }[])
        .map((r) => String(r.client_secret_secret_id ?? ""))
        .filter(Boolean);
      const values = await Promise.all(ids.map((id) => vaultSecret(admin, id)));
      out = values.filter(Boolean);
    }
  } catch {
    out = [];
  }
  secretCache.set(cacheKey, { at: Date.now(), secrets: out });
  return out;
}

async function verifyTokenMatches(admin: any, globalToken: string, appIdParam: string, token: string): Promise<boolean> {
  if (!token) return false;
  if (globalToken && token === globalToken) return true;
  if (!admin) return false;
  try {
    if (appIdParam) {
      const { data } = await admin
        .from("api_oauth_apps")
        .select("webhook_verify_token")
        .eq("id", appIdParam)
        .maybeSingle();
      const expected = String((data as { webhook_verify_token?: string } | null)?.webhook_verify_token ?? "");
      return expected.length > 0 && expected === token;
    }
    const { data } = await admin
      .from("api_oauth_apps")
      .select("id")
      .eq("webhook_verify_token", token)
      .limit(1);
    return Array.isArray(data) && data.length > 0;
  } catch {
    return false;
  }
}

serve(async (req: Request): Promise<Response> => {
  const url = new URL(req.url);
  const supaUrl = Deno.env.get("SUPABASE_URL") ?? Deno.env.get("SB_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SB_SECRET_KEY") ?? "";
  const globalSecrets = [
    Deno.env.get("META_APP_SECRET") ?? "",
    Deno.env.get("IG_APP_SECRET") ?? "",
    Deno.env.get("THREADS_APP_SECRET") ?? "",
  ].filter((s) => s.length > 0);
  const verifyToken = Deno.env.get("META_WEBHOOK_VERIFY_TOKEN") ?? "";
  const appParam = url.searchParams.get("app") ?? "";
  const admin = supaUrl && serviceKey ? createClient(supaUrl, serviceKey, { auth: { persistSession: false } }) : null;

  if (req.method === "GET") {
    const mode = url.searchParams.get("hub.mode");
    const token = url.searchParams.get("hub.verify_token") ?? "";
    const challenge = url.searchParams.get("hub.challenge") ?? "";
    if (mode === "subscribe" && (await verifyTokenMatches(admin, verifyToken, appParam, token))) {
      return text(challenge);
    }
    return text("forbidden", 403);
  }

  if (req.method !== "POST") return text("POST only", 405);
  if (!supaUrl || !serviceKey || !admin) return text("Function misconfigured.", 500);

  const raw = await req.text();
  let payload: any;
  try {
    payload = JSON.parse(raw);
  } catch {
    return text("bad json", 400);
  }

  const object = String(payload?.object ?? "");
  const isThreads = object === "threads" || (!object && (payload?.topic || payload?.app_id || payload?.values));
  const provider = object === "instagram" ? "instagram" : object === "page" ? "facebook" : isThreads ? "threads" : "";
  if (!provider) return text("ignored");

  // Facebook/Page events use the Meta app secret, Instagram Login events the
  // Instagram app secret, Threads its own. BYO apps add their customer secret.
  const secrets = [
    ...globalSecrets,
    ...(await byoSecrets(admin, provider, appParam)),
  ];
  if (!secrets.length) return text("Function misconfigured.", 500);
  const sig = req.headers.get("x-hub-signature-256");
  let signed = false;
  for (const secret of secrets) {
    if (await validSignature(raw, sig, secret)) {
      signed = true;
      break;
    }
  }
  if (!signed) return text("bad signature", 401);

  const jobs = new Map<string, Record<string, unknown>>();
  // One sweep per channel per 15-second window, run just after the window
  // closes: a burst of comments or messages (or Meta's retries) costs one
  // sweep, not one per event. Every event in the window lands before its job
  // runs, so none is skipped.
  const bucket = Math.floor(Date.now() / WEBHOOK_WINDOW_MS);
  const runAt = new Date((bucket + 1) * WEBHOOK_WINDOW_MS + 2_000).toISOString();

  const queue = (
    kind: string,
    channelId: string,
    extra: Record<string, unknown> = {},
    keySuffix = "",
  ) => {
    const idempotency_key = `wh:${kind}:${channelId}${keySuffix}:${bucket}`;
    jobs.set(idempotency_key, {
      kind,
      payload: { channel_id: channelId, ...extra },
      run_at: runAt,
      idempotency_key,
    });
  };

  if (isThreads) {
    // Threads sends a flat envelope: { app_id, topic, target_id, values }.
    // Per-account subscribed_apps does not exist; route by the app id to the
    // Channels connected with that Threads app (BYO or Sosial's shared app).
    const appId = String(payload?.app_id ?? "");
    let q = admin
      .from("connected_channels")
      .select("id")
      .eq("provider", "threads")
      .eq("status", "connected");
    if (appId) {
      const { data: appRow } = await admin
        .from("api_oauth_apps")
        .select("id")
        .eq("provider", "threads")
        .eq("client_id", appId)
        .maybeSingle();
      if (appRow?.id) {
        q = q.eq("oauth_app_id", appRow.id);
      } else if (appId === (Deno.env.get("THREADS_APP_ID") ?? "")) {
        q = q.is("oauth_app_id", null);
      } else {
        return text("ignored");
      }
    }
    const { data: chans } = await q;
    const ids = ((chans ?? []) as { id: string }[]).map((c) => c.id);
    if (!ids.length) return text("ignored");
    const values = Array.isArray(payload?.values) ? payload.values : payload?.values ? [payload.values] : [];
    const fields = new Set(values.map((v: any) => String(v?.field ?? "")));
    if (fields.has("replies") || fields.has("mentions") || (!fields.size && String(payload?.topic ?? "") === "moderate")) {
      // A replies webhook carries the root post id in target_id. Queue that
      // exact thread and let the worker skip the normal comment cadence, so
      // the comment is stored (and comment.created delivered) in seconds.
      const replyPostId = fields.has("replies")
        ? String(payload?.target_id ?? payload?.id ?? "").trim().slice(0, 200)
        : "";
      const extra: Record<string, unknown> = {
        on_demand: true,
        webhook: true,
        ...(replyPostId ? { post_id: replyPostId } : {}),
      };
      const suffix = replyPostId ? `:${replyPostId}` : "";
      for (const id of ids) queue("sync_comments", id, extra, suffix);
    }
  } else {
    // Instagram Login has two ids for one account: the app-scoped id in
    // external_id and the professional id webhook entries carry. Match either,
    // so resolve the whole (small) IG set once instead of querying per entry.
    let igById: Map<string, string[]> | null = null;
    if (provider === "instagram") {
      const { data } = await admin
        .from("connected_channels")
        .select("id,external_id,metadata")
        .eq("provider", "instagram")
        .eq("status", "connected");
      igById = new Map<string, string[]>();
      for (const c of (data ?? []) as { id: string; external_id: string; metadata: any }[]) {
        for (const key of [c.external_id, c.metadata?.igUserId, c.metadata?.igScopedId]) {
          const k = String(key ?? "");
          if (!k) continue;
          const list = igById.get(k) ?? [];
          list.push(c.id);
          igById.set(k, list);
        }
      }
    }

    for (const entry of Array.isArray(payload?.entry) ? payload.entry : []) {
      const externalId = String(entry?.id ?? "");
      if (!externalId) continue;

      let ids: string[];
      if (igById) {
        ids = igById.get(externalId) ?? [];
      } else {
        const { data: channels } = await admin
          .from("connected_channels")
          .select("id")
          .eq("provider", provider)
          .eq("external_id", externalId)
          .eq("status", "connected");
        ids = ((channels ?? []) as { id: string }[]).map((c) => c.id);
      }
      if (!ids.length) continue;

      for (const m of Array.isArray(entry?.messaging) ? entry.messaging : []) {
        const event = m?.message ?? m?.postback ?? m?.reaction;
        if (!event) continue; // read/delivery receipts need no sync
        for (const id of ids) queue("sync_inbox", id);
      }

      for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
        const field = String(change?.field ?? "");
        if (field !== "feed" && field !== "comments") continue;
        for (const id of ids) queue("sync_comments", id);
      }
    }
  }

  if (jobs.size) {
    const { error } = await admin
      .from("job_queue")
      .upsert([...jobs.values()], { onConflict: "idempotency_key", ignoreDuplicates: true });
    // 500 makes Meta retry; the windowed keys keep that safe.
    if (error) return text(`queue failed: ${error.message}`, 500);
  }

  return text("ok");
});

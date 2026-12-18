// vk-callback: VK Callback API receiver (p249), the meta-webhook pattern.
//
// POST { type, group_id, secret, object, event_id }
//   type "confirmation" → the community's confirmation code (plain text)
//   message_new / message_reply / message_edit          → queue sync_inbox
//   wall_reply_new / wall_reply_edit / wall_reply_restore → queue sync_comments
//   anything else → "ok"
//
// The worker does the reads (adapters/vk.ts); this endpoint never touches
// Vault and answers fast. VK retries anything that is not "ok", so every
// handled path answers "ok" and the windowed idempotency keys keep retries
// harmless. A 'wh:' key also stamps connected_channels.last_webhook_at
// (p233 trigger), which slows the cron sweep to a safety net.
//
// Setup in VK (community, Manage, API usage, Callback API):
//   URL      https://<project>/functions/v1/vk-callback
//   Secret   the VK_CALLBACK_SECRET value set on this function
//   Events   incoming messages, outgoing messages, wall comments
// Confirmation code: read from the channel (metadata.vkConfirmation, fetched
// by the worker when the access key has the "manage" permission), else
// VK_CALLBACK_CONFIRMATION when one community is connected.

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const WINDOW_MS = 15_000;

function text(body: string, status = 200): Response {
  return new Response(body, { status, headers: { "Content-Type": "text/plain" } });
}

function sameText(a: string, b: string): boolean {
  if (!a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const INBOX_EVENTS = new Set(["message_new", "message_reply", "message_edit"]);
const COMMENT_EVENTS = new Set(["wall_reply_new", "wall_reply_edit", "wall_reply_restore"]);

serve(async (req: Request): Promise<Response> => {
  if (req.method !== "POST") return text("POST only", 405);
  const supaUrl = Deno.env.get("SUPABASE_URL") ?? Deno.env.get("SB_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SB_SECRET_KEY") ?? "";
  const secret = Deno.env.get("VK_CALLBACK_SECRET") ?? "";
  if (!supaUrl || !serviceKey) return text("Function misconfigured.", 500);

  let payload: any;
  try {
    payload = await req.json();
  } catch {
    return text("bad json", 400);
  }
  const type = String(payload?.type ?? "");
  const groupId = String(payload?.group_id ?? "");
  if (!/^\d+$/.test(groupId)) return text("bad group", 400);

  const admin = createClient(supaUrl, serviceKey, { auth: { persistSession: false } });
  const { data } = await admin
    .from("connected_channels")
    .select("id,metadata")
    .eq("provider", "vk")
    .eq("external_id", groupId)
    .eq("status", "connected");
  const channels = (data ?? []) as { id: string; metadata: Record<string, any> | null }[];

  if (type === "confirmation") {
    const code = channels.map((c) => String(c.metadata?.vkConfirmation ?? "")).find(Boolean) ??
      Deno.env.get("VK_CALLBACK_CONFIRMATION") ?? "";
    return code ? text(code) : text("no confirmation code for this community", 404);
  }

  // Everything else must carry the shared secret.
  if (!secret || !sameText(String(payload?.secret ?? ""), secret)) return text("bad secret", 401);
  if (!channels.length) return text("ok");

  const kind = INBOX_EVENTS.has(type) ? "sync_inbox" : COMMENT_EVENTS.has(type) ? "sync_comments" : "";
  if (!kind) return text("ok");

  const bucket = Math.floor(Date.now() / WINDOW_MS);
  const runAt = new Date((bucket + 1) * WINDOW_MS + 2_000).toISOString();
  const jobs = channels.map((c) => ({
    kind,
    payload: { channel_id: c.id },
    run_at: runAt,
    idempotency_key: `wh:${kind}:${c.id}:${bucket}`,
  }));
  const { error } = await admin
    .from("job_queue")
    .upsert(jobs, { onConflict: "idempotency_key", ignoreDuplicates: true });
  if (error) return text(`queue failed: ${error.message}`, 500);
  return text("ok");
});

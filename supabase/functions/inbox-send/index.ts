// inbox-send — queue a DM send for the unified sync worker (p92).
//
// POST { conversation_id, text }
//   WhatsApp also: file { path, mime, name, size } uploaded through the media
//   function's chat-upload (text is then its caption), or
//   reaction { message_id, emoji } ("" takes it back), or
//   reply_to: the WhatsApp id of the message this one answers (p379), or
//   template { id, values } (p375): also after 24 hours; file only when the
//   template has a photo, video or PDF on top and none of its own.
// → 200 { queued: true } | { ok:false, error, upgrade? } | hard errors
//
// Gates: user JWT → active membership of the conversation's workspace →
// paid plan → the conversation's channel must be connected and speak DM
// (facebook, instagram, mastodon, x, bluesky, and since p249 telegram, vk). The worker sends
// through the adapter and writes the message row; the UI sees it land via
// the next messages read.

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { CAPTION_MAX, goodReaction, type OutFile, readOutFile } from "../_shared/chatFiles.ts";
import { asText, cannotSend, filled, HEADER_FILES, readValues, viewOf } from "../_shared/whatsappTemplates.ts";

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
};

function fail(msg: string, upgrade = false): Response {
  return Response.json({ ok: false, error: msg, ...(upgrade ? { upgrade: true } : {}) }, { headers: CORS });
}
function bad(msg: string, status = 400): Response {
  return Response.json({ error: msg }, { status, headers: CORS });
}

// p249: Telegram (people who started the bot) and VK community messages.
const SUPPORTED = new Set(["facebook", "instagram", "mastodon", "bluesky", "telegram", "vk", "tiktok_business", "whatsapp"]);
const NOT_YET: Record<string, string> = {
  threads: "Unified Inbox for Threads is coming in the next release.",
  youtube: "Messaging is not offered by the YouTube API.",
  linkedin: "Unified messaging for LinkedIn is planned.",
  tiktok: "Unified messaging for TikTok is not available, the API only exposes comments.",
  wordpress: "WordPress has no direct messages, comments only.",
  hashnode: "Hashnode has no direct messages, comments only.",
  devto: "DEV has no direct messages, comments only.",
  gmb: "Google Business Profile messaging is not offered through the API, reviews only.",
  pinterest: "Messaging is not exposed by the Pinterest API.",
};

serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return fail("POST only");

  const supaUrl = Deno.env.get("SUPABASE_URL") ?? Deno.env.get("SB_URL") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SB_PUBLISHABLE_KEY") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SB_SECRET_KEY") ?? "";
  if (!supaUrl || !anonKey || !serviceKey) return fail("Function misconfigured, missing Supabase env.");

  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) return bad("Sign in first.", 401);
  const userClient = createClient(supaUrl, anonKey, { global: { headers: { Authorization: authHeader } } });
  const { data: ud, error: uErr } = await userClient.auth.getUser();
  const user = ud?.user;
  if (uErr || !user) return bad("Sign in first.", 401);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return fail("Body must be JSON.");
  }
  const conversationId = String(body["conversation_id"] ?? "");
  const text = String(body["text"] ?? body["message"] ?? "").trim();
  if (!conversationId) return fail("conversation_id required.");
  const reaction = body["reaction"] as { message_id?: unknown; emoji?: unknown } | undefined;
  const wantsFile = !!body["file"];
  const template = body["template"] as { id?: unknown; values?: unknown } | undefined;
  const replyTo = String(body["reply_to"] ?? "").slice(0, 300);
  if (!text && !wantsFile && !reaction && !template) return fail("Write a message first.");
  if (text.length > 4096) return fail("Messages are limited to 4096 characters.");

  const admin = createClient(supaUrl, serviceKey);

  // Conversation → channel → workspace, never client-supplied.
  const { data: conv, error: cvErr } = await admin
    .from("conversations")
    .select("id, workspace_id, channel_id, platform, last_in_at")
    .eq("id", conversationId)
    .maybeSingle();
  if (cvErr || !conv) return fail("Conversation not found, refresh your inbox.");
  const workspace_id = String((conv as any).workspace_id);

  // Membership gate (service client bypasses RLS — this IS the check).
  const { data: mem } = await admin
    .from("workspace_members")
    .select("id")
    .eq("workspace_id", workspace_id)
    .eq("user_id", user.id)
    .eq("status", "active")
    .limit(1);
  if (!mem || mem.length === 0) return bad("Not a member of this workspace.", 403);

  // Only on the channels this person has in Team (p339).
  const { data: mayUse } = await admin.rpc("member_can_use_channel", { p_user: user.id, p_channel: (conv as any).channel_id });
  if (mayUse !== true) return fail("You do not have access to this channel. Ask an owner or admin of your team.");

  // Paid-only feature, resolved by the canonical DB function.
  const { data: planRow } = await admin.rpc("workspace_plan", { p_workspace_id: workspace_id });
  const plan = typeof planRow === "string" && planRow ? planRow : "free";
  if (plan === "free") return fail("Direct messages are available on paid plans. Upgrade to unlock the Messages inbox.", true);

  // The channel must still be connected and speak DM.
  const { data: ch, error: chErr } = await admin
    .from("connected_channels")
    .select("id, provider, status")
    .eq("id", (conv as any).channel_id)
    .eq("workspace_id", workspace_id)
    .maybeSingle();
  if (chErr || !ch) return fail("Channel not found in this workspace.");
  if ((ch as any).status !== "connected") return fail("That channel is disconnected, reconnect it in Connect.");
  const provider = String((ch as any).provider);
  if (NOT_YET[provider]) return fail(NOT_YET[provider]);
  if (provider !== "whatsapp" && (wantsFile || reaction || template || replyTo)) return fail("Files, templates, reactions and quotes can only be sent on WhatsApp.");
  if (provider !== "whatsapp" && text.length > 2000) return fail("Messages are limited to 2000 characters.");
  if (provider === "whatsapp") {
    const { data: allowed } = await admin.rpc("crm_allowed", { p_workspace: workspace_id });
    if (allowed !== true) return fail("WhatsApp is part of the Ultimate plan.", true);
    const lastIn = Date.parse(String((conv as any).last_in_at ?? ""));
    if (!template && !(lastIn > Date.now() - 24 * 3600 * 1000)) {
      return fail("WhatsApp only lets you reply within 24 hours of their last message. You can reply again when they write.");
    }
  }
  // X only with the X inbox switch on (self-hosted installs; off on the hosted service).
  const xOn = provider === "x" && (await admin.rpc("x_inbox_enabled")).data === true;
  if (!SUPPORTED.has(provider) && !xOn) return fail("This channel cannot send direct messages.");

  let file: OutFile | null = null;
  if (wantsFile) {
    const f = readOutFile(body["file"], workspace_id, String((ch as any).id));
    if (typeof f === "string") return fail(f);
    if (text.length > CAPTION_MAX) return fail(`The words with a file can be up to ${CAPTION_MAX} characters.`);
    file = f;
  }
  if (reaction && !goodReaction(reaction.emoji)) return fail("Pick one emoji.");

  if (template) {
    const id = String(template.id ?? "");
    const { data: row } = /^[0-9a-f-]{36}$/i.test(id)
      ? await admin.from("whatsapp_templates").select("id,name,language,format,components,file").eq("id", id).eq("workspace_id", workspace_id).maybeSingle()
      : { data: null };
    // deno-lint-ignore no-explicit-any
    const t = row as any;
    if (!t) return fail("This template is gone. Pick another one.");
    const never = cannotSend(t);
    if (never) return fail(never);
    const got = readValues(t, template.values);
    if ("error" in got) return fail(got.error);
    const view = viewOf(t);
    const needs = ["image", "video", "document"].includes(view.header.kind);
    const top = needs ? file ?? t.file : null;
    if (needs && (!top || HEADER_FILES[top.mime]?.kind !== view.header.kind)) {
      return fail(`This template needs a ${view.header.kind === "image" ? "photo" : view.header.kind === "video" ? "MP4 video" : "PDF"} on top. Add one.`);
    }
    const { error } = await admin.rpc("whatsapp_queue_template", {
      p_conversation: conversationId, p_template: t.id, p_text: asText(filled(t, got.values)), p_values: got.values,
      p_extra: view.buttons.length ? { choices: view.buttons.map((b) => b.text) } : {}, p_file: top,
    });
    if (error) return fail(error.code === "22023" ? error.message : `Could not queue the message (${error.message}).`);
    return Response.json({ ok: true, queued: true }, { headers: CORS });
  }

  const { error: qErr } = reaction
    ? await admin.rpc("whatsapp_queue_reaction", { p_conversation: conversationId, p_message: String(reaction.message_id ?? ""), p_emoji: reaction.emoji })
    : replyTo
    ? await admin.rpc("whatsapp_queue_reply", { p_conversation: conversationId, p_reply: replyTo, p_text: text, p_file: file })
    : file
    ? await admin.rpc("whatsapp_queue_file", { p_conversation: conversationId, p_text: text, p_file: file })
    : await admin.rpc("enqueue_send_message", { p_channel: (ch as any).id, p_conversation: conversationId, p_text: text });
  if (qErr) {
    if (/invalid_reaction|invalid input syntax/i.test(String(qErr.message))) return fail("You can only react to messages they sent in the last 30 days.");
    if (/invalid_reply/i.test(String(qErr.message))) return fail("You can only quote messages from the last 30 days that are still there.");
    if (/invalid_message/i.test(String(qErr.message))) return fail(`Write a message between 1 and ${provider === "whatsapp" ? 4096 : 2000} characters.`);
    return fail(`Could not queue the message (${qErr.message}).`);
  }
  return Response.json({ ok: true, queued: true }, { headers: CORS });
});

// telegram-webhook: Telegram Bot API updates into the unified inbox (p249).
//
// POST ?bot=<bot id>, header X-Telegram-Bot-Api-Secret-Token
//   → 200 "ok" | 401 bad secret | 500 (Telegram retries non-2xx)
//
// The Bot API keeps no history a bot can read back, so unlike meta-webhook
// (which only queues a sweep) this function writes the rows itself, into the
// same tables the worker fills for every other provider:
//   private chat with the bot     → conversations + messages (direction in)
//   discussion group of a channel → comments, filed under the channel post
//
// The worker registers this webhook per bot (adapters/telegram.ts prepare())
// with secret_token = hex(HMAC-SHA256(TELEGRAM_WEBHOOK_SECRET, "telegram:<bot id>")),
// and stores metadata.botId / tgCommentsChatId on the channel, which is how
// an update finds its channels. A bot connected in two workspaces fans out:
// ids carry the Sosial channel id so the rows never collide.
//
// Plain-language limits (shown by the inbox, not enforced here): a bot only
// hears from people who started it, and only sees group messages as an admin.
//
// Supabase secrets: TELEGRAM_WEBHOOK_SECRET (same value as on the worker).

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const enc = new TextEncoder();

function text(body: string, status = 200): Response {
  return new Response(body, { status, headers: { "Content-Type": "text/plain" } });
}

async function expectedSecret(secret: string, botId: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`telegram:${botId}`)));
  return Array.from(sig).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const iso = (seconds: unknown): string => {
  const n = Number(seconds);
  return new Date(Number.isFinite(n) && n > 0 ? n * 1000 : Date.now()).toISOString();
};

function personName(from: any): string {
  const name = [from?.first_name, from?.last_name].filter(Boolean).join(" ").trim();
  if (name) return name;
  return from?.username ? `@${from.username}` : "Telegram user";
}

/** Text of a message, or a short stand-in for media without a caption. */
function bodyOf(m: any): string {
  const t = String(m?.text ?? m?.caption ?? "").trim();
  if (t) return t;
  if (m?.photo) return "(photo)";
  if (m?.video || m?.video_note) return "(video)";
  if (m?.voice || m?.audio) return "(voice message)";
  if (m?.sticker) return m.sticker.emoji ? `(sticker ${m.sticker.emoji})` : "(sticker)";
  if (m?.document) return "(file)";
  return "";
}

/** The channel post a discussion-group copy stands for. */
function forwardedPostId(m: any): string | null {
  const id = m?.forward_origin?.message_id ?? m?.forward_from_message_id;
  return id ? String(id) : null;
}

interface Channel {
  id: string;
  workspace_id: string;
  external_id: string;
  metadata: Record<string, any> | null;
}

serve(async (req: Request): Promise<Response> => {
  if (req.method !== "POST") return text("POST only", 405);
  const supaUrl = Deno.env.get("SUPABASE_URL") ?? Deno.env.get("SB_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SB_SECRET_KEY") ?? "";
  const secret = Deno.env.get("TELEGRAM_WEBHOOK_SECRET") ?? "";
  if (!supaUrl || !serviceKey || !secret) return text("Function misconfigured.", 500);

  const botId = new URL(req.url).searchParams.get("bot") ?? "";
  if (!/^\d+$/.test(botId)) return text("bad bot", 400);
  const given = req.headers.get("x-telegram-bot-api-secret-token") ?? "";
  if (!sameText(given, await expectedSecret(secret, botId))) return text("bad secret", 401);

  let update: any;
  try {
    update = await req.json();
  } catch {
    return text("bad json", 400);
  }
  const edited = !!update?.edited_message;
  const msg = update?.message ?? update?.edited_message;
  if (!msg?.chat) return text("ok"); // channel_post and others: nothing to file

  const admin = createClient(supaUrl, serviceKey, { auth: { persistSession: false } });
  const { data: rows, error: chErr } = await admin
    .from("connected_channels")
    .select("id,workspace_id,external_id,metadata")
    .eq("provider", "telegram")
    .eq("status", "connected")
    .eq("metadata->>botId", botId);
  if (chErr) return text(`lookup failed: ${chErr.message}`, 500);
  const channels = (rows ?? []) as Channel[];
  if (!channels.length) return text("ok");

  const chatId = String(msg.chat.id);
  const chatType = String(msg.chat.type ?? "");

  try {
    if (chatType === "private") {
      for (const ch of channels) await filePrivate(admin, ch, msg, chatId, edited);
    } else if (chatType === "group" || chatType === "supergroup") {
      for (const ch of channels) {
        if (String(ch.metadata?.tgCommentsChatId ?? "") !== chatId) continue;
        await fileGroup(admin, ch, msg, chatId, botId, edited);
      }
    }
  } catch (e) {
    return text(`write failed: ${(e as Error).message}`, 500);
  }
  return text("ok");
});

async function filePrivate(admin: any, ch: Channel, msg: any, chatId: string, edited: boolean): Promise<void> {
  const externalId = `${ch.id}:${chatId}`;
  const sentAt = iso(msg.date);
  const body = bodyOf(msg);
  const from = msg.from ?? msg.chat;

  const { data: conv, error } = await admin
    .from("conversations")
    .upsert({
      workspace_id: ch.workspace_id,
      channel_id: ch.id,
      platform: "telegram",
      external_id: externalId,
      participant_external_id: chatId,
      participant_name: personName(from),
      ...(edited ? {} : { last_message_at: sentAt }),
      synced_at: new Date().toISOString(),
    }, { onConflict: "workspace_id,platform,external_id" })
    .select("id")
    .single();
  if (error || !conv) throw new Error(error?.message ?? "conversation upsert failed");

  if (edited) {
    await admin.from("messages").update({ body }).eq("conversation_id", conv.id).eq("external_id", String(msg.message_id));
    return;
  }
  const { error: mErr } = await admin.from("messages").upsert({
    conversation_id: conv.id,
    external_id: String(msg.message_id),
    direction: "in",
    body,
    attachments: [],
    sent_at: sentAt,
    status: "sent",
  }, { onConflict: "conversation_id,external_id", ignoreDuplicates: true });
  if (mErr) throw new Error(mErr.message);

  // Unread = inbound messages since our last outbound one (same rule as the sweep).
  const { data: lastOut } = await admin
    .from("messages").select("sent_at").eq("conversation_id", conv.id).eq("direction", "out")
    .order("sent_at", { ascending: false }).limit(1);
  let q = admin.from("messages").select("id", { count: "exact", head: true })
    .eq("conversation_id", conv.id).eq("direction", "in");
  if (lastOut?.[0]?.sent_at) q = q.gt("sent_at", lastOut[0].sent_at);
  const { count } = await q;
  await admin.from("conversations").update({ unread_count: Math.min(count ?? 1, 200) }).eq("id", conv.id);
}

async function fileGroup(admin: any, ch: Channel, msg: any, chatId: string, botId: string, edited: boolean): Promise<void> {
  // The channel post's copy in the group: remember which post it stands for.
  if (msg.is_automatic_forward) {
    const postId = forwardedPostId(msg);
    if (!postId) return;
    await admin.from("telegram_threads").upsert({
      channel_id: ch.id, chat_id: chatId, thread_id: String(msg.message_id), post_id: postId,
    }, { onConflict: "channel_id,chat_id,thread_id", ignoreDuplicates: true });
    return;
  }

  const externalId = `${ch.id}:${chatId}:${msg.message_id}`;
  if (edited) {
    await admin.from("comments").update({ body: bodyOf(msg) }).eq("platform", "telegram").eq("external_id", externalId);
    return;
  }

  const reply = msg.reply_to_message;
  let postId: string | null = null;
  let parent: string | null = null;
  if (reply?.is_automatic_forward) {
    postId = forwardedPostId(reply);
    if (postId) {
      await admin.from("telegram_threads").upsert({
        channel_id: ch.id, chat_id: chatId, thread_id: String(reply.message_id), post_id: postId,
      }, { onConflict: "channel_id,chat_id,thread_id", ignoreDuplicates: true });
    }
  } else {
    const thread = msg.message_thread_id ?? reply?.message_thread_id;
    if (thread) {
      const { data } = await admin.from("telegram_threads").select("post_id")
        .eq("channel_id", ch.id).eq("chat_id", chatId).eq("thread_id", String(thread)).maybeSingle();
      postId = data?.post_id ?? null;
    }
    if (reply?.message_id) parent = `${ch.id}:${chatId}:${reply.message_id}`;
  }
  // Ordinary group chat, not under a channel post: not a comment.
  if (!postId) return;

  const asChannel = msg.sender_chat && String(msg.sender_chat.id) === String(ch.external_id);
  const isOwn = !!asChannel || String(msg.from?.id ?? "") === botId;
  const { error } = await admin.from("comments").upsert({
    workspace_id: ch.workspace_id,
    channel_id: ch.id,
    platform: "telegram",
    external_post_id: postId,
    external_id: externalId,
    parent_external_id: parent,
    author_name: msg.sender_chat ? String(msg.sender_chat.title ?? "Telegram channel") : personName(msg.from),
    author_avatar: null,
    // The person's id, so Sosial can DM them if they started the bot (p251).
    author_external_id: msg.sender_chat ? null : (msg.from?.id ? String(msg.from.id) : null),
    body: bodyOf(msg),
    created_at: iso(msg.date),
    is_own: isOwn,
    status: isOwn ? "replied" : "new",
  }, { onConflict: "workspace_id,platform,external_id", ignoreDuplicates: true });
  if (error) throw new Error(error.message);
}

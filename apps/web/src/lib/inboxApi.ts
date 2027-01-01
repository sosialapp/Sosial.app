import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { X_INBOX } from '@/lib/xInbox';
import { NO_CHANNEL_ACCESS, channelAllowed, type ChannelLimit } from '@/lib/chatAccess';

/**
 * DMs and latest posts for API keys and MCP (p248), one implementation for
 * both: /api/v1/conversations, /api/v1/channel-posts and the MCP tools
 * list_conversations, list_messages, reply_to_message, list_channel_posts and
 * delete_channel_post. Callers pass the service-role client and a workspace
 * they already authorised; every query here is scoped to that workspace.
 * `channels` is the caller's channel limit (p339, lib/chatAccess): chats on
 * other channels are treated as not there.
 */

export type ApiResult<T> = { ok: true; data: T } | { ok: false; code: ApiErrorCode; message: string };
export type ApiErrorCode = 'not_found' | 'validation_failed' | 'forbidden' | 'channel_not_connected' | 'rate_limited' | 'internal_error';

/** HTTP status for each error code (REST). */
export const STATUS: Record<ApiErrorCode, number> = {
  not_found: 404,
  validation_failed: 422,
  forbidden: 403,
  channel_not_connected: 409,
  rate_limited: 429,
  internal_error: 500,
};

/** DMs the send function can answer; mirrors supabase/functions/inbox-send. */
export const DM_PROVIDERS = new Set(['facebook', 'instagram', 'mastodon', 'bluesky', 'telegram', 'vk', 'tiktok_business', ...(X_INBOX ? ['x'] : [])]);
/** Meta only lets a business answer within 24 hours of the person's last message. */
export const DM_WINDOW_HOURS: Record<string, number> = { facebook: 24, instagram: 24 };

/** Networks with no delete for apps (mirror of worker remoteDelete.ts). */
export const NO_REMOTE_DELETE: Record<string, string> = {
  tiktok: 'TikTok does not let apps delete videos. Delete it in the TikTok app.',
  tiktok_business: 'TikTok does not let apps delete videos. Delete it in the TikTok app.',
};
/** Instagram accounts connected with an Instagram login (worker sets
 *  metadata.deleteInApp; mirror of remoteDelete.ts IG_DELETE_IN_APP). */
export const IG_LOGIN_NO_DELETE =
  'Instagram does not let apps delete posts on accounts connected with an Instagram login. Open the post and delete it in the Instagram app.';

/** Why posts on this channel cannot be deleted by Sosial, or null if they can. */
export function noDeleteReason(provider: string, metadata: Record<string, unknown> | null | undefined): string | null {
  if (NO_REMOTE_DELETE[provider]) return NO_REMOTE_DELETE[provider];
  if (metadata?.deleteInApp === true) return provider === 'instagram' ? IG_LOGIN_NO_DELETE : 'This network does not let apps delete posts on this account. Delete it in its app.';
  if (!REMOTE_DELETE.has(provider)) return 'This network does not let apps delete posts.';
  return null;
}
export const REMOTE_DELETE = new Set([
  'facebook', 'instagram', 'threads', 'x', 'youtube', 'bluesky', 'mastodon', 'linkedin', 'pinterest',
  'gmb', 'telegram', 'discord', 'vk', 'wordpress', 'ghost', 'devto', 'hashnode',
]);

const err = <T>(code: ApiErrorCode, message: string): ApiResult<T> => ({ ok: false, code, message });

export interface ConversationRow {
  id: string;
  channel_id: string;
  platform: string;
  participant_name: string | null;
  last_message_at: string | null;
  unread_count: number;
  last_message: { direction: string; body: string; sent_at: string } | null;
}

export async function listConversations(
  admin: SupabaseClient,
  workspaceId: string,
  opts: { channelId?: string; unreadOnly?: boolean; limit?: number; offset?: number; allowX?: boolean; channels: ChannelLimit },
): Promise<ApiResult<{ conversations: ConversationRow[]; next_cursor: string | null }>> {
  const limit = Math.min(50, Math.max(1, opts.limit ?? 20));
  const off = Math.max(0, opts.offset ?? 0);
  let q = admin
    .from('conversations')
    .select('id, channel_id, platform, participant_name, last_message_at, unread_count')
    .eq('workspace_id', workspaceId)
    .neq('platform', X_INBOX || opts.allowX ? '' : 'x')
    .neq('platform', 'whatsapp') // not in the API yet
    .order('last_message_at', { ascending: false })
    .range(off, off + limit - 1);
  if (opts.channels) q = q.in('channel_id', opts.channels);
  if (opts.channelId) q = q.eq('channel_id', opts.channelId);
  if (opts.unreadOnly) q = q.gt('unread_count', 0);
  const { data, error } = await q;
  if (error) return err('internal_error', 'Could not load conversations.');
  const rows = (data ?? []) as Omit<ConversationRow, 'last_message'>[];
  const last = new Map<string, ConversationRow['last_message']>();
  if (rows.length) {
    const { data: msgs } = await admin
      .from('messages')
      .select('conversation_id, direction, body, sent_at')
      .in('conversation_id', rows.map((r) => r.id))
      .order('sent_at', { ascending: false })
      .limit(rows.length * 5);
    for (const m of (msgs ?? []) as { conversation_id: string; direction: string; body: string; sent_at: string }[]) {
      if (!last.has(m.conversation_id)) last.set(m.conversation_id, { direction: m.direction, body: m.body, sent_at: m.sent_at });
    }
  }
  return {
    ok: true,
    data: {
      conversations: rows.map((r) => ({ ...r, last_message: last.get(r.id) ?? null })),
      next_cursor: rows.length === limit ? String(off + limit) : null,
    },
  };
}

export async function listMessages(
  admin: SupabaseClient,
  workspaceId: string,
  conversationId: string,
  limit: number,
  channels: ChannelLimit,
): Promise<ApiResult<{ conversation: Record<string, unknown>; messages: Record<string, unknown>[] }>> {
  const { data: conv } = await admin
    .from('conversations')
    .select('id, channel_id, platform, participant_name')
    .eq('id', conversationId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (!conv || !channelAllowed(channels, (conv as { channel_id: string }).channel_id)) return err('not_found', 'Conversation not found in this workspace.');
  const { data, error } = await admin
    .from('messages')
    .select('id, direction, body, attachments, sent_at, status')
    .eq('conversation_id', conversationId)
    .order('sent_at', { ascending: false })
    .limit(Math.min(100, Math.max(1, limit)));
  if (error) return err('internal_error', 'Could not load messages.');
  return { ok: true, data: { conversation: conv as Record<string, unknown>, messages: (data ?? []) as Record<string, unknown>[] } };
}

/** Sending DMs is a paid feature, the same rule as the inbox-send function. */
export async function paidPlan(admin: SupabaseClient, workspaceId: string): Promise<ApiResult<true>> {
  const { data } = await admin.rpc('workspace_plan', { p_workspace_id: workspaceId });
  const plan = typeof data === 'string' && data ? data : 'free';
  if (plan === 'free') return err('forbidden', 'Direct messages are available on paid plans. Upgrade to send them.');
  return { ok: true, data: true };
}

export interface ReplyTarget {
  id: string;
  channel_id: string;
  platform: string;
  participant_name: string | null;
}

/** Everything that can refuse a DM before it is queued. */
export async function checkMessageReply(
  admin: SupabaseClient,
  workspaceId: string,
  conversationId: string,
  channels: ChannelLimit,
  allowX = false,
): Promise<ApiResult<ReplyTarget>> {
  const { data: c } = await admin
    .from('conversations')
    .select('id, channel_id, platform, participant_name')
    .eq('id', conversationId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  const conv = c as ReplyTarget | null;
  if (!conv || !channelAllowed(channels, conv.channel_id)) return err('not_found', 'Conversation not found in this workspace.');
  if (!DM_PROVIDERS.has(conv.platform) && !(allowX && conv.platform === 'x')) {
    return err('validation_failed', 'Sosial cannot send DMs on this channel.');
  }
  const paid = await paidPlan(admin, workspaceId);
  if (!paid.ok) return paid;
  const windowH = DM_WINDOW_HOURS[conv.platform];
  if (windowH) {
    const { data: lastIn } = await admin
      .from('messages')
      .select('sent_at')
      .eq('conversation_id', conv.id)
      .eq('direction', 'in')
      .order('sent_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    const at = (lastIn as { sent_at?: string } | null)?.sent_at;
    if (!at || Date.now() - Date.parse(at) > windowH * 3_600_000) {
      return err('validation_failed', `Meta only lets a business reply within ${windowH} hours of the person’s last message. Wait until they write again.`);
    }
  }
  const { data: ch } = await admin
    .from('connected_channels')
    .select('id, status')
    .eq('id', conv.channel_id)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  const channel = ch as { id: string; status: string } | null;
  if (!channel) return err('not_found', 'The channel that owns this conversation is gone.');
  if (channel.status !== 'connected') return err('channel_not_connected', 'That channel is disconnected. Reconnect it in Connect.');
  return { ok: true, data: conv };
}

export async function queueMessageReply(
  admin: SupabaseClient,
  target: ReplyTarget,
  text: string,
  apiPayg = false,
): Promise<ApiResult<{ conversation_id: string; channel_id: string; provider: string; queued: true }>> {
  const body = text.trim();
  if (!body || body.length > 2000) return err('validation_failed', 'Write a message between 1 and 2000 characters.');
  const { error } = await admin.rpc('enqueue_send_message', {
    p_channel: target.channel_id,
    p_conversation: target.id,
    p_text: body,
    ...(apiPayg ? { p_api_payg: true } : {}),
  });
  if (error) return rpcError(error.message);
  return { ok: true, data: { conversation_id: target.id, channel_id: target.channel_id, provider: target.platform, queued: true } };
}

/** Queue a refresh of a channel's latest posts (normal: once a minute;
 *  explicit refresh: once per 15 seconds so a button press updates quickly). */
async function queuePostsSync(admin: SupabaseClient, channelId: string, force = false): Promise<void> {
  const slot = force ? String(Math.floor(Date.now() / 15_000)) : new Date().toISOString().slice(0, 16);
  await admin.from('job_queue').insert({
    kind: 'sync_channel_posts',
    payload: { channel_id: channelId },
    run_at: new Date().toISOString(),
    idempotency_key: `sync_channel_posts:${channelId}:${force ? 'f' : 'n'}:${slot}`,
  });
}

export async function listChannelPosts(
  admin: SupabaseClient,
  workspaceId: string,
  channelId: string,
  limit: number,
  /** The channels this person may see (p345), null for all. */
  only: ChannelLimit,
  opts: { force?: boolean } = {},
): Promise<ApiResult<{ channel_id: string; provider: string; can_delete: boolean; delete_note: string | null; synced_at: string | null; read_error: string | null; refreshing: boolean; posts: Record<string, unknown>[] }>> {
  const { data: ch } = await admin
    .from('connected_channels')
    .select('id, provider, metadata')
    .eq('id', channelId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (!ch) return err('not_found', 'Channel not found in this workspace.');
  if (!channelAllowed(only, channelId)) return err('forbidden', NO_CHANNEL_ACCESS);
  const [posts, sync] = await Promise.all([
    admin
      .from('channel_posts')
      .select('id, provider, url, body, media_kind, posted_at, likes, comments, shares, views, post_target_id, delete_requested_at, delete_error')
      .eq('channel_id', channelId)
      .is('deleted_at', null)
      .order('posted_at', { ascending: false, nullsFirst: false })
      .limit(Math.min(50, Math.max(1, limit))),
    admin.from('channel_post_syncs').select('synced_at, error').eq('channel_id', channelId).maybeSingle(),
  ]);
  if (posts.error) return err('internal_error', 'Could not load posts.');
  const s = sync.data as { synced_at?: string; error?: string | null } | null;
  // Stale, never read, or an explicit refresh: fetch fresh network posts
  // (and their metrics) through the worker.
  const stale = opts.force === true || !s?.synced_at || Date.now() - Date.parse(s.synced_at) > 10 * 60_000;
  if (stale) await queuePostsSync(admin, channelId, opts.force === true);
  const chRow = ch as { provider: string; metadata: Record<string, unknown> | null };
  const deleteNote = noDeleteReason(chRow.provider, chRow.metadata);
  return {
    ok: true,
    data: {
      channel_id: channelId,
      provider: chRow.provider,
      can_delete: deleteNote === null,
      delete_note: deleteNote,
      synced_at: s?.synced_at ?? null,
      read_error: s?.error ?? null,
      refreshing: stale,
      posts: (posts.data ?? []).map((p) => {
        const { post_target_id, ...rest } = p as Record<string, unknown> & { post_target_id: string | null };
        return { ...rest, sent_with_sosial: !!post_target_id };
      }),
    },
  };
}

export interface DeletablePost {
  id: string;
  provider: string;
  body: string | null;
  url: string | null;
  deleted_at: string | null;
}

export async function checkChannelPostDelete(
  admin: SupabaseClient,
  workspaceId: string,
  postId: string,
  role: string | null,
): Promise<ApiResult<DeletablePost>> {
  const { data: p } = await admin
    .from('channel_posts')
    .select('id, provider, body, url, deleted_at, channel_id')
    .eq('id', postId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  const post = p as (DeletablePost & { channel_id: string }) | null;
  if (!post) return err('not_found', 'Post not found in this workspace.');
  const { data: ch } = await admin.from('connected_channels').select('metadata').eq('id', post.channel_id).maybeSingle();
  const why = noDeleteReason(post.provider, (ch as { metadata: Record<string, unknown> | null } | null)?.metadata);
  if (why) return err('validation_failed', why);
  if (role !== null && role !== 'owner' && role !== 'admin') return err('forbidden', 'Only owners and admins can delete posts on the network.');
  return { ok: true, data: post };
}

export async function queueChannelPostDelete(
  admin: SupabaseClient,
  post: DeletablePost,
): Promise<ApiResult<{ channel_post_id: string; provider: string; queued: boolean; already_deleted?: true }>> {
  if (post.deleted_at) return { ok: true, data: { channel_post_id: post.id, provider: post.provider, queued: false, already_deleted: true } };
  await admin.from('channel_posts').update({ delete_requested_at: new Date().toISOString(), delete_error: null }).eq('id', post.id);
  const { error } = await admin.from('job_queue').insert({
    kind: 'delete_channel_post',
    payload: { channel_post_id: post.id },
    run_at: new Date().toISOString(),
    idempotency_key: `delete_channel_post:${post.id}:${Date.now()}`,
  });
  if (error) return err('internal_error', 'Could not queue the delete.');
  return { ok: true, data: { channel_post_id: post.id, provider: post.provider, queued: true } };
}

/* ------------------- DM the commenter / start a DM (p251) ------------------- */

const RPC_CODES: [RegExp, ApiErrorCode, string][] = [
  [/paid_only/, 'forbidden', 'Direct messages are available on paid plans. Upgrade to send them.'],
  [/invalid_message/, 'validation_failed', 'Write a message between 1 and 2000 characters.'],
  [/invalid_recipient/, 'validation_failed', 'Say who the message is for: a handle, profile link or platform id.'],
  [/own_comment/, 'validation_failed', 'That comment is your own.'],
  [/already_sent/, 'validation_failed', 'This person already got a private reply to this comment. Facebook and Instagram allow one.'],
  [/unsupported/, 'validation_failed', 'This network does not let Sosial send that message.'],
  [/channel_not_connected/, 'channel_not_connected', 'That channel is disconnected. Reconnect it in Connect.'],
  [/not_found/, 'not_found', 'Not found in this workspace.'],
];

function rpcError<T>(message: string): ApiResult<T> {
  const limited = message.match(/rate_limited:\s*([^\n]+)/i);
  if (limited) return err('rate_limited', limited[1].trim());
  for (const [re, code, text] of RPC_CODES) if (re.test(message)) return err(code, text);
  return err('internal_error', 'Could not queue the message.');
}

export interface CommentTarget {
  id: string;
  platform: string;
  author_name: string | null;
  body: string;
}

/** The comment to answer or DM, scoped to the workspace (the RPC re-checks everything else). */
export async function findComment(admin: SupabaseClient, workspaceId: string, commentId: string, channels: ChannelLimit): Promise<ApiResult<CommentTarget>> {
  const { data } = await admin
    .from('comments')
    .select('id, channel_id, platform, author_name, body')
    .eq('id', commentId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (!data) return err('not_found', 'Comment not found in this workspace.');
  if (!channelAllowed(channels, (data as { channel_id: string }).channel_id)) return err('forbidden', NO_CHANNEL_ACCESS);
  return { ok: true, data: data as CommentTarget };
}

/** Queue a private DM to the comment's author; the worker sends it. */
export async function queuePrivateReply(
  admin: SupabaseClient,
  comment: CommentTarget,
  text: string,
  apiPayg = false,
): Promise<ApiResult<{ comment_id: string; provider: string; queued: true }>> {
  const { error } = await admin.rpc('request_private_reply', { p_comment: comment.id, p_text: text, p_api_payg: apiPayg });
  if (error) return rpcError(error.message);
  return { ok: true, data: { comment_id: comment.id, provider: comment.platform, queued: true } };
}

export async function findDmChannel(
  admin: SupabaseClient,
  workspaceId: string,
  channelId: string,
  channels: ChannelLimit,
): Promise<ApiResult<{ id: string; provider: string }>> {
  const { data } = await admin
    .from('connected_channels')
    .select('id, provider')
    .eq('id', channelId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (!data) return err('not_found', 'Channel not found in this workspace.');
  if (!channelAllowed(channels, channelId)) return err('forbidden', NO_CHANNEL_ACCESS);
  return { ok: true, data: data as { id: string; provider: string } };
}

/** Queue a brand-new DM; poll the returned request for sent / failed. */
export async function queueStartConversation(
  admin: SupabaseClient,
  channel: { id: string; provider: string },
  recipient: string,
  text: string,
  apiPayg = false,
): Promise<ApiResult<{ request_id: string; channel_id: string; provider: string; status: 'queued' }>> {
  const { data, error } = await admin.rpc('request_start_conversation', {
    p_channel: channel.id,
    p_recipient: recipient,
    p_text: text,
    p_api_payg: apiPayg,
  });
  if (error) return rpcError(error.message);
  return { ok: true, data: { request_id: String(data), channel_id: channel.id, provider: channel.provider, status: 'queued' } };
}

/** Where a started DM stands. */
export async function getDmRequest(
  admin: SupabaseClient,
  workspaceId: string,
  requestId: string,
  channels: ChannelLimit,
): Promise<ApiResult<Record<string, unknown>>> {
  const { data } = await admin
    .from('direct_message_requests')
    .select('id, channel_id, recipient, status, error, conversation_id, created_at, sent_at')
    .eq('id', requestId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (!data || !channelAllowed(channels, (data as { channel_id: string }).channel_id)) return err('not_found', 'Message request not found in this workspace.');
  return { ok: true, data: data as Record<string, unknown> };
}

/**
 * Unified sync engine (p92). One job per channel:
 *   sync_inbox    — DM conversations + messages → conversations/messages
 *   sync_comments — pages of comments per published post → comments
 *   send_message  — user-initiated DM send (edge function enqueues)
 *   reply_comment — user-initiated comment reply (edge function enqueues)
 *
 * Rules from the spec: official endpoints only (through the adapters),
 * idempotent writes (dedupe by external ids), bell notifications fire on
 * genuinely NEW comment rows only (PostgREST ignore-duplicates returns just
 * the inserted rows), plain-language errors for the UI.
 */
import type { Job } from './db';
import { rest, readSecret, deferJob, callRpc } from './db';
import { restPatch } from './rest';
import { adapterFor } from './adapters';
import { MissingScope, SetupNeeded } from './adapters/http';
import { facebookCommentExtras } from './adapters/facebook';
import { instagramCommentExtras } from './adapters/instagram';
import type { Account, DirectResult, InboxAdapter, NormalizedComment, OwnPost } from './adapters/types';
import { ensureToken as ensureXToken } from './x';
import { ensureToken as ensureYtToken } from './youtube';
import { ensureToken as ensureLiToken } from './linkedin';
import { liPostUrl } from './adapters/linkedin';
import { ensureToken as ensureThreadsToken } from './threads';
import { ensureToken as ensureGmbToken } from './gmb';
import { ensureToken as ensureTikTokBusinessToken } from './tiktokBusiness';
import { debug, info, warn } from './logger';
import { reconnectMessage } from './channelAuth';
import { autoDmAllowed, autoReplySendAllowed, hasCommentRule, isGenericAuthorName } from './autoReply';
import { aiAutoSendAllowed } from './aiReply';
import { zapSendAllowed } from './zap';
import { recheckDue, threadNeedsRead, threadRecheckDue } from './cadence';
import { budgetSpent, inBackoff } from './usage';
import { xInboxEnabled } from './xInbox';
import { reactWhatsapp, sendTemplate, sendWhatsapp, type ChatFile, type TemplateJob } from './whatsapp';

/* ----------------------------- channel loading ---------------------------- */

interface DbChannel {
  id: string;
  workspace_id: string;
  provider: string;
  external_id: string;
  instance_url: string | null;
  handle?: string | null;
  display_name?: string | null;
  status?: string;
  metadata: Record<string, any> | null;
  oauth_app_id?: string | null;
  api_profile_id?: string | null;
  api_backoff_until?: string | null;
  comments_cursor?: string | null;
  workspaces?: { is_payg?: boolean } | { is_payg?: boolean }[] | null;
  channel_tokens:
    | { access_token_secret_id: string | null; refresh_token_secret_id: string | null; expires_at: string | null }
    | { access_token_secret_id: string | null; refresh_token_secret_id: string | null; expires_at: string | null }[]
    | null;
}

const UNIFIED_PROVIDERS = [
  'facebook', 'instagram', 'mastodon', 'bluesky', 'threads', 'youtube', 'linkedin', 'x',
  // p249: Telegram (bot DMs + discussion group), VK (wall + community
  // messages), WordPress, Hashnode, DEV (read only), Google Business reviews.
  'telegram', 'vk', 'wordpress', 'hashnode', 'devto', 'gmb',
  // p293: TikTok API for Business Accounts comments + Business Messaging.
  'tiktok_business',
];

async function loadChannel(channelId: string): Promise<DbChannel | null> {
  const rows = await rest<DbChannel[]>(
    `/rest/v1/connected_channels?id=eq.${encodeURIComponent(channelId)}` +
      `&select=id,workspace_id,provider,external_id,instance_url,handle,display_name,status,metadata,oauth_app_id,api_profile_id,api_backoff_until,comments_cursor,workspaces(is_payg),channel_tokens(access_token_secret_id,refresh_token_secret_id,expires_at)`,
  );
  return rows?.[0] ?? null;
}

function channelIsPayg(c: DbChannel): boolean {
  const w = Array.isArray(c.workspaces) ? c.workspaces[0] : c.workspaces;
  return w?.is_payg === true;
}

/** Vault-resolved access token. X and YouTube rotate hourly tokens on the fly;
 *  Threads is here because its 60-day token has no other thing keeping it
 *  alive, so a comment sweep must extend it rather than 401 on it. */
async function channelToken(c: DbChannel): Promise<string> {
  const t = Array.isArray(c.channel_tokens) ? c.channel_tokens[0] : c.channel_tokens;
  if (!t?.access_token_secret_id) {
    throw new Error(`${c.provider} token missing, reconnect the channel.`);
  }
  // Threads long-lived tokens die 60 days after connect unless they are
  // extended; reading comments must not be the thing that 401s.
  if (c.provider === 'threads') return ensureThreadsToken({
    target: { id: '', provider: 'threads', caption: null, options: {}, status: 'inbox' },
    post: { id: '', title: '', body: '' },
    media: [],
    channel: { id: c.id, external_id: c.external_id, instance_url: c.instance_url, metadata: c.metadata ?? {}, oauth_app_id: c.oauth_app_id ?? null },
    secrets: {
      access_secret_id: t.access_token_secret_id,
      refresh_secret_id: t.refresh_token_secret_id,
      expires_at: t.expires_at,
    },
  } as any);
  if (c.provider === 'tiktok_business') return ensureTikTokBusinessToken({
    channel: {
      id: c.id,
      external_id: c.external_id,
      instance_url: c.instance_url,
      metadata: c.metadata ?? {},
      oauth_app_id: c.oauth_app_id ?? null,
    },
    secrets: {
      access_secret_id: t.access_token_secret_id,
      refresh_secret_id: t.refresh_token_secret_id,
      expires_at: t.expires_at,
    },
  });
  // Google access tokens last an hour, so comments/replies need the same
  // refresh treatment X gets; the old token is useless by the next sweep.
  // LinkedIn's ~60-day token refreshes the same way (rotating refresh token).
  if (c.provider === 'youtube' || c.provider === 'linkedin' || c.provider === 'gmb') return (
    c.provider === 'linkedin' ? ensureLiToken : c.provider === 'gmb' ? ensureGmbToken : ensureYtToken
  )({
    target: { id: '', provider: c.provider, caption: null, options: {}, status: 'inbox' },
    post: { id: '', title: '', body: '' },
    media: [],
    channel: { id: c.id, external_id: c.external_id, instance_url: c.instance_url, metadata: c.metadata ?? {}, oauth_app_id: c.oauth_app_id ?? null },
    secrets: {
      access_secret_id: t.access_token_secret_id,
      refresh_secret_id: t.refresh_token_secret_id,
      expires_at: t.expires_at,
    },
  } as any);
  const secret = await readSecret(t.access_token_secret_id);
  if (!secret) throw new Error(`${c.provider} token unavailable, reconnect the channel.`);
  if (c.provider === 'x') return ensureXToken({
    target: { id: '', provider: 'x', caption: null, options: {}, status: 'inbox' },
    post: { id: '', title: '', body: '' },
    media: [],
    channel: { id: c.id, external_id: c.external_id, instance_url: c.instance_url, metadata: c.metadata ?? {}, oauth_app_id: c.oauth_app_id ?? null },
    secrets: { access_secret_id: t.access_token_secret_id, refresh_secret_id: null, expires_at: t.expires_at },
  } as any);
  return secret;
}

function accountOf(c: DbChannel, token: string): Account {
  return {
    id: c.id,
    workspaceId: c.workspace_id,
    payg: channelIsPayg(c),
    provider: c.provider,
    externalId: c.external_id,
    instanceUrl: c.instance_url,
    displayId: c.handle ?? c.display_name ?? null,
    metadata: c.metadata ?? undefined,
    token,
  };
}

/* ------------------------------ platform setup ---------------------------- */

/** A setup step the user has to take (bot admin, community messages...) is
 *  re-checked this often; Refresh (on_demand) checks at once. */
const SETUP_BACKOFF_MS = 30 * 60 * 1000;

type SetupKind = 'inbox' | 'comments';

/** Merge into the channel's metadata and keep the in-memory row in step. */
async function patchMetadata(
  c: DbChannel,
  set: Record<string, unknown>,
  drop: string[] = [],
  extra: Record<string, unknown> = {},
): Promise<void> {
  const next: Record<string, any> = { ...(c.metadata ?? {}), ...set };
  for (const k of drop) delete next[k];
  await restPatch('connected_channels', c.id, { metadata: next, ...extra });
  c.metadata = next;
}

/** Remember the plain-language step (shown by the inbox) and back off. */
async function noteSetup(c: DbChannel, kind: SetupKind, message: string): Promise<void> {
  await patchMetadata(
    c,
    { [`${kind}Setup`]: message, [`${kind}SetupAt`]: new Date().toISOString() },
    [],
    { last_error: message },
  );
  warn(`sync_${kind} channel ${c.id}: ${c.provider} needs setup, backing off`);
}

async function clearSetup(c: DbChannel, kind: SetupKind, merge: Record<string, unknown> | null = null): Promise<void> {
  const has = !!c.metadata?.[`${kind}Setup`];
  if (!has && !merge) return;
  await patchMetadata(c, merge ?? {}, [`${kind}Setup`, `${kind}SetupAt`], has ? { last_error: null } : {});
}

/**
 * Run the adapter's platform-side setup before a sweep. false = stop here:
 * the channel waits on the user (the step is stored for the inbox to show).
 */
async function prepareChannel(
  c: DbChannel,
  adapter: InboxAdapter,
  account: Account,
  kind: SetupKind,
  onDemand: boolean,
): Promise<boolean> {
  const at = Date.parse(String(c.metadata?.[`${kind}SetupAt`] ?? '')) || 0;
  if (c.metadata?.[`${kind}Setup`] && !onDemand && Date.now() - at < SETUP_BACKOFF_MS) {
    debug(`sync_${kind} channel ${c.id}: waiting on ${c.provider} setup`);
    return false;
  }
  if (!adapter.prepare) return true;
  try {
    const merge = await adapter.prepare(account, kind);
    await clearSetup(c, kind, merge);
    account.metadata = c.metadata ?? undefined;
    return true;
  } catch (e) {
    if (e instanceof SetupNeeded) {
      await noteSetup(c, kind, e.message);
      return false;
    }
    throw e;
  }
}

/* ------------------------------- REST plumbing ---------------------------- */

async function restInsert<T>(table: string, body: any[], opts?: { onConflict?: string }): Promise<T[]> {
  const qs = opts?.onConflict ? `?on_conflict=${opts.onConflict}` : '';
  const rows = await rest<T[]>(
    `/rest/v1/${table}${qs}`,
    {
      method: 'POST',
      headers: { Prefer: 'return=representation,resolution=ignore-duplicates' },
      body: JSON.stringify(body),
    },
  );
  return Array.isArray(rows) ? rows : [];
}

/**
 * Inserts skip rows that already exist, so a picture the platform starts
 * returning later (or a signed CDN url that rotated) would never land. Patch
 * the picture onto existing rows whenever it is missing or changed, one
 * request per distinct url (one person's comments share it).
 */
async function refreshAvatars(
  table: 'comments' | 'conversations',
  column: 'author_avatar' | 'participant_avatar',
  platform: string,
  rows: { externalId: string; avatar: string | null }[],
): Promise<void> {
  const byUrl = new Map<string, string[]>();
  for (const r of rows) {
    if (!r.avatar) continue;
    const list = byUrl.get(r.avatar) ?? [];
    list.push(r.externalId);
    byUrl.set(r.avatar, list);
  }
  for (const [url, ids] of byUrl) {
    const quoted = `"${url.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
    const qs =
      `platform=eq.${encodeURIComponent(platform)}` +
      `&external_id=in.(${ids.map((id) => `"${encodeURIComponent(id)}"`).join(',')})` +
      `&or=(${column}.is.null,${column}.neq.${encodeURIComponent(quoted)})`;
    try {
      await rest(`/rest/v1/${table}?${qs}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({ [column]: url }),
      });
    } catch (e: any) {
      warn(`avatar refresh ${table}: ${String(e?.message ?? e).slice(0, 120)}`);
    }
  }
}

/* -------------------------------- inbox ----------------------------------- */

const INBOX_CONVOS_PER_SWEEP = 50;
const INBOX_PAGES_PER_CONVO = 3;

export async function handleSyncInbox(job: Job): Promise<void> {
  const channelId = String(job.payload?.channel_id ?? '');
  if (!channelId) throw new Error(`job ${job.id}: missing channel_id`);
  debug(`sync_inbox channel ${channelId} (job ${job.id})`);

  const c = await loadChannel(channelId);
  if (!c) { debug(`channel ${channelId} gone`); return; }
  if (c.status && c.status !== 'connected') return;
  if (inBackoff(c.api_backoff_until)) {
    debug(`sync_inbox channel ${channelId}: ${c.provider} API backoff until ${c.api_backoff_until}`);
    return;
  }
  const xPayg = c.provider === 'x' && channelIsPayg(c);
  if (c.provider === 'x' && !xInboxEnabled() && !xPayg) {
    // X inbox switch off (hosted service): no DMs, replies or mentions are read,
    // except for API PAYG workspaces.
    debug(`sync_inbox channel ${channelId}: x inbox is off (X_INBOX), skipping`);
    return;
  }
  if (!UNIFIED_PROVIDERS.includes(c.provider)) {
    throw new Error(
      `Unified Inbox for ${c.provider} is coming in the next release.`,
    );
  }
  const adapter = adapterFor(c.provider);
  const account = accountOf(c, await channelToken(c));

  // Comments-only providers (Threads) have no DM surface: nothing to sync.
  if (!adapter.capabilities().inbox && !xPayg) {
    debug(`sync_inbox channel ${channelId}: ${c.provider} has no messaging API, skipping`);
    return;
  }

  // A provider that refuses DM reads for a plan/scope reason will refuse
  // forever; probing every 5 minutes only fills the dead-letter queue. Back
  // off for six hours (or until the channel is reconnected / metadata reset).
  const blockedAt = Date.parse(String(c.metadata?.dmBlockedAt ?? '')) || 0;
  if (c.metadata?.dmBlocked && Date.now() - blockedAt < 6 * 60 * 60 * 1000) {
    debug(`sync_inbox channel ${channelId}: ${c.provider} DM access blocked, backing off`);
    return;
  }
  if (!(await prepareChannel(c, adapter, account, 'inbox', job.payload?.on_demand === true))) return;

  let page;
  try {
    page = await adapter.listConversations(account, null);
    await clearSetup(c, 'inbox');
  } catch (e: any) {
    if (e instanceof SetupNeeded) {
      await noteSetup(c, 'inbox', e.message);
      return;
    }
    if (e instanceof MissingScope) {
      const msg = String(e.message).slice(0, 500);
      await restPatch('connected_channels', c.id, {
        metadata: {
          ...(c.metadata ?? {}),
          dmBlocked: true,
          dmBlockedAt: new Date().toISOString(),
        },
        last_error: msg,
      });
      warn(`sync_inbox channel ${channelId}: ${c.provider} token lacks the messaging scope, needs a reconnect, backing off 6h`);
      return;
    }
    const msg = String(e?.message ?? e);
    if (/\b403\b/.test(msg) && /(dm|message)/i.test(msg)) {
      await restPatch('connected_channels', c.id, {
        metadata: {
          ...(c.metadata ?? {}),
          dmBlocked: true,
          dmBlockedAt: new Date().toISOString(),
        },
        last_error: msg,
      });
      warn(`sync_inbox channel ${channelId}: provider refused DM access, backing off 6h`);
      return;
    }
    // Dead auth is a reconnect prompt, not a retry loop: mark it expired so
    // the bell/badge flow can ask for a reconnect once.
    if (/expired|invalid_grant|invalid_token|unauthorized|\b401\b/i.test(msg)) {
      const reason = reconnectMessage(c.provider);
      await restPatch('connected_channels', c.id, { status: 'expired', last_error: reason });
      warn(`sync_inbox channel ${channelId}: auth-dead, marked expired`);
      return;
    }
    throw e;
  }
  const incoming = page.items.slice(0, INBOX_CONVOS_PER_SWEEP);
  if (c.metadata?.dmBlocked) {
    const { dmBlocked: _blocked, dmBlockedAt: _blockedAt, ...restMeta } = c.metadata;
    await restPatch('connected_channels', c.id, { metadata: restMeta, last_error: null });
  }
  if (!incoming.length) return;

  // upsert-ignore: conflicts are live rows, only new ones come back
  const inserted = await restInsert<any>('conversations',
    incoming.map((conv) => ({
      workspace_id: c.workspace_id,
      channel_id: c.id,
      platform: c.provider,
      external_id: conv.externalId,
      participant_external_id: conv.participantExternalId ?? null,
      participant_name: conv.participantName,
      participant_avatar: conv.participantAvatar,
      last_message_at: conv.lastMessageAt,
      unread_count: conv.unreadCount,
    })), { onConflict: 'workspace_id,platform,external_id' });
  await refreshAvatars('conversations', 'participant_avatar', c.provider,
    incoming.map((conv) => ({ externalId: conv.externalId, avatar: conv.participantAvatar })));

  const known = await rest<any[]>(
    `/rest/v1/conversations?channel_id=eq.${encodeURIComponent(c.id)}&platform=eq.${encodeURIComponent(c.provider)}` +
      `&external_id=in.(${incoming.map((cv) => `"${cv.externalId}"`).join(',')})` +
      `&select=id,external_id,cursor,last_message_at,unread_count`,
  );
  const byExternal = new Map<string, any>((known ?? []).map((row) => [row.external_id, row]));
  debug(`sync_inbox channel ${channelId}: ${inserted.length} new, ${known?.length ?? 0} tracked`);

  for (const conv of incoming) {
    // A usage header said the window is nearly full: stop reading, the
    // sweep after the backoff picks up where this one stopped.
    if (budgetSpent()) break;
    const row = byExternal.get(conv.externalId);
    if (!row) continue;
    // Skip unchanged conversations: the newest message is the same one we
    // already stored, so a page fetch would be pure waste (every 5 min).
    const newestAt = conv.lastMessageAt ?? '';
    const storedAt = row.last_message_at ?? '';
    const moved = newestAt !== storedAt || inserted.some((i) => i.external_id === conv.externalId);
    const stored = await rest<string[]>(
      `/rest/v1/messages?conversation_id=eq.${row.id}&select=external_id&external_id=not.is.null&limit=400`,
    );
    const have = new Set((stored ?? []).map((x) => String(x)));

    // `row.cursor` is a legacy flag here: it marks threads that predate the
    // head-first sweep below, so they keep being polled until they catch up.
    if (moved || row.cursor || !have.size) {
      const newMessages: { externalId: string; direction: 'in' | 'out'; body: string; attachments: { url: string }[]; sentAt: string }[] = [];
      // Every provider pages *backwards* in time, so a stored cursor can only
      // walk into history. Always start at the head (newest page) — that is
      // the only place an inbound message can appear. One extra page of
      // history is imported the first time a thread is seen.
      let cursor: string | null = null;
      let pages = 0;
      for (let p = 0; p < INBOX_PAGES_PER_CONVO; p++) {
        const mp = await adapter.listMessages(account, conv.externalId, cursor);
        if (!mp.items.length) break;
        newMessages.push(...mp.items.filter((m) => !have.has(m.externalId)));
        pages += 1;
        if (have.size || pages >= 2) break;
        cursor = mp.cursor;
        if (!cursor) break;
      }
      if (newMessages.length) {
        // Two sweeps can overlap on the same thread (cron + webhook), and
        // both see the same unseen message. Ignore the loser instead of
        // losing the whole batch to a 23505.
        await restInsert('messages', newMessages.map((m) => ({
          conversation_id: row.id,
          external_id: m.externalId,
          direction: m.direction,
          body: m.body,
          attachments: m.attachments ?? [],
          sent_at: m.sentAt,
          status: 'sent',
        })), { onConflict: 'conversation_id,external_id' });
      }
      // The legacy backwards cursor is dead weight now; clear it so the
      // thread falls back to change detection on the next sweep.
      if (row.cursor) await restPatch('conversations', row.id, { cursor: null });
    }

    // Derived unread: inbound messages newer than our last outbound one.
    // Platform counters are 0 for some providers (X), which left the dot off,
    // and they go stale after we reply, so the count is always recomputed.
    const lastOut = await rest<any[]>(
      `/rest/v1/messages?conversation_id=eq.${row.id}&direction=eq.out&select=sent_at&order=sent_at.desc&limit=1`,
    );
    const after = lastOut?.[0]?.sent_at ? encodeURIComponent(String(lastOut[0].sent_at)) : null;
    const inbound = await rest<any[]>(
      `/rest/v1/messages?conversation_id=eq.${row.id}&direction=eq.in${after ? `&sent_at=gt.${after}` : ''}&select=id&limit=200`,
    );
    const unread = Math.min((inbound ?? []).length, 200);

    // Row hygiene: lastMessageAt + unread mirror the platform state.
    await restPatch('conversations', row.id, {
      last_message_at: newestAt || null,
      unread_count: unread,
      ...(conv.participantExternalId
        ? { participant_external_id: conv.participantExternalId }
        : {}),
      participant_name: conv.participantName,
      participant_avatar: conv.participantAvatar,
      synced_at: new Date().toISOString(),
    });
  }
}

/* -------------------------------- comments -------------------------------- */

const COMMENTS_POSTS_PER_SWEEP = 20;

/** Longest caption kept for the post strip; the feed shows two lines. */
const POST_CONTEXT_CHARS = 400;

interface CommentTarget {
  remote_id: string | null;
  remote_url?: string | null;
  post_id?: string | null;
}

/**
 * Cache the post behind each thread (p101) so the inbox can show what was
 * commented on. The adapter read that found the comments already carried the
 * caption, permalink and poster frame, so this costs no extra platform call.
 * Posts the platform did not hand back — older Sosial posts, providers with
 * no timeline read — fall back to the row we published, which still gives a
 * caption and a link. Failures are logged, never raised: the strip is
 * decoration and must not fail a comment sweep.
 */
/** A link for posts the platform gave none for (LinkedIn publishes return a URN only). */
function fallbackPostUrl(provider: string, id: string): string | null {
  return provider === 'linkedin' ? liPostUrl(id) : null;
}

async function cachePostContext(
  channel: DbChannel,
  targets: CommentTarget[],
  fromPlatform: Map<string, OwnPost>,
): Promise<void> {
  const now = new Date().toISOString();
  const base = {
    workspace_id: channel.workspace_id,
    channel_id: channel.id,
    platform: channel.provider,
    synced_at: now,
  };
  const rows: Record<string, any>[] = [];
  const missing: CommentTarget[] = [];

  for (const t of targets) {
    const id = String(t.remote_id ?? '');
    if (!id) continue;
    const p = fromPlatform.get(id);
    if (!p) { missing.push(t); continue; }
    rows.push({
      ...base,
      external_id: id,
      url: p.url || t.remote_url || fallbackPostUrl(channel.provider, id),
      body: p.text ? p.text.slice(0, POST_CONTEXT_CHARS) : null,
      thumbnail: p.thumbnail ?? null,
      media_kind: p.mediaKind ?? null,
      posted_at: p.postedAt ?? null,
    });
  }

  if (missing.length) {
    try {
      const postIds = missing.map((m) => String(m.post_id ?? '')).filter(Boolean);
      const posts = postIds.length
        ? await rest<any[]>(
            `/rest/v1/posts?id=in.(${postIds.map((id) => `"${id}"`).join(',')})&select=id,title,body`,
          )
        : [];
      const byId = new Map((posts ?? []).map((p) => [String(p.id), p]));
      for (const m of missing) {
        const post = byId.get(String(m.post_id ?? ''));
        const caption = [post?.title, post?.body].filter(Boolean).join('\n\n');
        rows.push({
          ...base,
          external_id: String(m.remote_id),
          url: m.remote_url || fallbackPostUrl(channel.provider, String(m.remote_id)),
          body: caption ? caption.slice(0, POST_CONTEXT_CHARS) : null,
          thumbnail: null,
          media_kind: null,
          posted_at: null,
        });
      }
    } catch (e: any) {
      warn(`sync_comments channel ${channel.id}: post context read failed (${String(e?.message ?? e).slice(0, 120)})`);
    }
  }

  if (!rows.length) return;
  try {
    await rest('/rest/v1/comment_posts?on_conflict=channel_id,external_id', {
      method: 'POST',
      headers: { Prefer: 'return=minimal,resolution=merge-duplicates' },
      body: JSON.stringify(rows),
    });
  } catch (e: any) {
    warn(`sync_comments channel ${channel.id}: post cache write failed (${String(e?.message ?? e).slice(0, 120)})`);
  }
}

/** Platforms whose post-list comment count includes replies to comments, so
 *  an unchanged count means an unchanged thread. Bluesky and Mastodon count
 *  direct replies only and Threads only says "has replies"; those fall back
 *  to an age-based cadence (cadence.ts). */
const COUNT_COVERS_REPLIES = new Set(['facebook', 'instagram', 'youtube', 'devto', 'hashnode', 'gmb']);

interface ThreadRow {
  external_id: string;
  comment_count: number | null;
  comments_synced_at: string | null;
  posted_at: string | null;
}

const quoteIn = (ids: string[]): string => ids.map((id) => `"${encodeURIComponent(id)}"`).join(',');

/** What the last read of each thread saw (p123 columns on comment_posts). */
async function threadRows(channelId: string, ids: string[]): Promise<Map<string, ThreadRow>> {
  const out = new Map<string, ThreadRow>();
  for (let i = 0; i < ids.length; i += 50) {
    const rows = await rest<ThreadRow[]>(
      `/rest/v1/comment_posts?channel_id=eq.${encodeURIComponent(channelId)}` +
        `&external_id=in.(${quoteIn(ids.slice(i, i + 50))})` +
        `&select=external_id,comment_count,comments_synced_at,posted_at`,
    ).catch(() => [] as ThreadRow[]);
    for (const r of rows ?? []) out.set(String(r.external_id), r);
  }
  return out;
}

/** Remember what a thread read saw, so the next sweep can skip it. */
async function markThreadsRead(
  c: DbChannel,
  rows: { external_id: string; comment_count: number | null }[],
): Promise<void> {
  if (!rows.length) return;
  const now = new Date().toISOString();
  try {
    await rest('/rest/v1/comment_posts?on_conflict=channel_id,external_id', {
      method: 'POST',
      headers: { Prefer: 'return=minimal,resolution=merge-duplicates' },
      body: JSON.stringify(rows.map((r) => ({
        workspace_id: c.workspace_id,
        channel_id: c.id,
        platform: c.provider,
        external_id: r.external_id,
        comment_count: r.comment_count,
        comments_synced_at: now,
      }))),
    });
  } catch (e: any) {
    warn(`sync_comments channel ${c.id}: thread state write failed (${String(e?.message ?? e).slice(0, 120)})`);
  }
}

/** Repair older Instagram rows stored as "Instagram user" before the adapter
 *  read the real username and author id from from{}. */
async function backfillCommentAuthors(c: DbChannel, rows: NormalizedComment[]): Promise<void> {
  if (c.provider !== 'instagram' || !rows.length) return;
  const byExt = new Map(rows.map((r) => [r.externalId, r]));
  try {
    const existing = await rest<{
      id: string; external_id: string; author_name: string | null; author_external_id: string | null;
    }[]>(
      `/rest/v1/comments?workspace_id=eq.${encodeURIComponent(c.workspace_id)}&platform=eq.${encodeURIComponent(c.provider)}` +
        `&external_id=in.(${quoteIn(rows.map((r) => r.externalId))})` +
        `&select=id,external_id,author_name,author_external_id`,
    );
    for (const cur of existing ?? []) {
      const cm = byExt.get(String(cur.external_id));
      if (!cm) continue;
      const nextExt = cm.authorExternalId ?? null;
      const extChanged = !!nextExt && cur.author_external_id == null;
      const nameChanged = !isGenericAuthorName(cm.authorName) && cur.author_name !== cm.authorName;
      if (!extChanged && !nameChanged) continue;
      await restPatch('comments', cur.id, {
        ...(extChanged ? { author_external_id: nextExt } : {}),
        ...(nameChanged ? { author_name: cm.authorName } : {}),
      });
    }
  } catch (e: any) {
    warn(`comment author backfill failed: ${String(e?.message ?? e).slice(0, 120)}`);
  }
}

/** YouTube text may be kept 30 days since we last read it (youtubeRefresh.ts):
 *  a comment seen again takes its current text, and its time starts over. */
async function markCommentsRead(c: DbChannel, rows: NormalizedComment[]): Promise<void> {
  const where = (ids: string[]) =>
    `/rest/v1/comments?workspace_id=eq.${encodeURIComponent(c.workspace_id)}&platform=eq.youtube&external_id=in.(${quoteIn(ids)})`;
  try {
    for (let i = 0; i < rows.length; i += 50) {
      const part = rows.slice(i, i + 50);
      const ids = part.map((r) => r.externalId);
      const byExt = new Map(part.map((r) => [r.externalId, r]));
      const saved = await rest<{ id: string; external_id: string; body: string; author_name: string | null }[]>(
        `${where(ids)}&select=id,external_id,body,author_name`,
      );
      for (const s of saved ?? []) {
        const cm = byExt.get(String(s.external_id));
        if (cm && (cm.body !== s.body || cm.authorName !== s.author_name)) {
          await restPatch('comments', s.id, { body: cm.body, author_name: cm.authorName });
        }
      }
      await rest(where(ids), {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({ synced_at: new Date().toISOString() }),
      });
    }
  } catch (e: any) {
    warn(`youtube comments of channel ${c.id}: could not save the read time (${String(e?.message ?? e).slice(0, 120)})`);
  }
}

/** Store one thread's comments; returns how many were genuinely new. */
async function storeComments(c: DbChannel, remoteId: string, rows: NormalizedComment[]): Promise<number> {
  if (!rows.length) return 0;
  // Unique per workspace (workspace_id, platform, external_id): duplicates
  // are live comments, the returned list is exactly the genuinely-new ones.
  // Our own replies are stored too (is_own), so the thread reads like the
  // platform thread.
  const newRows = await restInsert<any>('comments',
    rows.map((cm) => ({
      workspace_id: c.workspace_id,
      channel_id: c.id,
      platform: c.provider,
      external_post_id: remoteId,
      external_id: cm.externalId,
      parent_external_id: cm.parentExternalId,
      author_name: cm.authorName,
      author_avatar: cm.authorAvatar,
      // Who wrote it, for DMing them later (p251 column).
      author_external_id: cm.authorExternalId ?? null,
      body: cm.body,
      created_at: cm.createdAt,
      is_own: !!cm.isOwn,
      status: cm.hidden ? 'hidden' : cm.isOwn ? 'replied' : 'new',
      // Stars on Google reviews (p249 column). Only sent for reviews, so
      // every other provider's insert is unchanged.
      ...(c.provider === 'gmb' ? { rating: cm.rating ?? null } : {}),
    })), { onConflict: 'workspace_id,platform,external_id' });

  await backfillCommentAuthors(c, rows);
  await refreshAvatars('comments', 'author_avatar', c.provider,
    rows.map((cm) => ({ externalId: cm.externalId, avatar: cm.authorAvatar })));

  if (c.provider === 'youtube') await markCommentsRead(c, rows);

  // Badges replace the old per-comment bell, so nothing is inserted into
  // notifications here; community_unseen() counts these rows directly.
  return newRows.length;
}

/**
 * X: one mentions read since the last sweep instead of a search per thread.
 * Keeps replies in threads we know (posts Sosial published, threads already
 * in the inbox) and direct replies to our own root posts; anything else in
 * the mentions timeline is someone else's conversation.
 */
async function syncNewReplies(c: DbChannel, adapter: InboxAdapter, account: Account): Promise<void> {
  const res = await adapter.listNewReplies!(account, c.comments_cursor ?? null);
  if (res.items.length) {
    const [targets, threads] = await Promise.all([
      rest<CommentTarget[]>(
        `/rest/v1/post_targets?channel_id=eq.${encodeURIComponent(c.id)}&status=eq.sent&remote_id=not.is.null` +
          `&select=remote_id,remote_url,post_id&order=sent_at.desc.nullslast&limit=500`,
      ).catch(() => [] as CommentTarget[]),
      rest<{ external_id: string }[]>(
        `/rest/v1/comment_posts?channel_id=eq.${encodeURIComponent(c.id)}&select=external_id&limit=5000`,
      ).catch(() => [] as { external_id: string }[]),
    ]);
    // A Sosial thread is saved as "id1,id2,..."; each part is its own post.
    const targetById = new Map<string, CommentTarget>();
    for (const t of targets ?? []) {
      for (const part of String(t.remote_id ?? '').split(',')) {
        if (part.trim()) targetById.set(part.trim(), { ...t, remote_id: part.trim() });
      }
    }
    const cached = new Set((threads ?? []).map((r) => String(r.external_id)));
    const byPost = new Map<string, NormalizedComment[]>();
    for (const r of res.items) {
      if (!r.directToRoot && !targetById.has(r.postId) && !cached.has(r.postId)) continue;
      const list = byPost.get(r.postId) ?? [];
      list.push(r);
      byPost.set(r.postId, list);
    }
    // Context for threads the inbox hasn't seen yet; known ones keep theirs.
    const unseen = [...byPost.keys()].filter((id) => !cached.has(id));
    if (unseen.length) {
      await cachePostContext(
        c,
        unseen.map((id) => targetById.get(id) ?? { remote_id: id, remote_url: `https://x.com/i/status/${id}` }),
        new Map(),
      );
    }
    let added = 0;
    for (const [postId, rows] of byPost) added += await storeComments(c, postId, rows);
    await markThreadsRead(c, [...byPost.keys()].map((id) => ({ external_id: id, comment_count: null })));
    debug(`sync_comments channel ${c.id}: ${res.items.length} mentions, ${byPost.size} threads, ${added} new`);
  }
  if (res.newestId && res.newestId !== c.comments_cursor) {
    await restPatch('connected_channels', c.id, { comments_cursor: res.newestId });
  }
}

/** A token without the comments scope stays that way until a new sign-in, so
 *  one read a day is enough to notice the channel was reconnected. */
const COMMENTS_BLOCK_MS = 24 * 60 * 60 * 1000;

export async function handleSyncComments(job: Job): Promise<void> {
  const channelId = String(job.payload?.channel_id ?? '');
  if (!channelId) throw new Error(`job ${job.id}: missing channel_id`);
  debug(`sync_comments channel ${channelId} (job ${job.id})`);

  const c = await loadChannel(channelId);
  if (!c) { debug(`channel ${channelId} gone`); return; }
  if (c.status && c.status !== 'connected') return;
  if (inBackoff(c.api_backoff_until)) {
    debug(`sync_comments channel ${channelId}: ${c.provider} API backoff until ${c.api_backoff_until}`);
    return;
  }
  const xPayg = c.provider === 'x' && channelIsPayg(c);
  if (c.provider === 'x' && !xInboxEnabled() && !xPayg) {
    debug(`sync_comments channel ${channelId}: x inbox is off (X_INBOX), skipping`);
    return;
  }
  if (!UNIFIED_PROVIDERS.includes(c.provider)) {
    throw new Error(
      `Unified comments for ${c.provider} are coming in the next release.`,
    );
  }
  const commentsBlockedAt = Date.parse(String(c.metadata?.commentsBlockedAt ?? '')) || 0;
  if (c.metadata?.commentsBlocked && Date.now() - commentsBlockedAt < COMMENTS_BLOCK_MS) {
    debug(`sync_comments channel ${channelId}: ${c.provider} comments permission missing, backing off`);
    return;
  }
  // LinkedIn comments are read for Company Pages only (posting as the member
  // has no comment scope): skip quietly, publishing is unaffected.
  if (c.provider === 'linkedin' && !String(c.metadata?.liOrgId ?? '').trim()) {
    debug(`sync_comments channel ${channelId}: linkedin posts as the member, no Page comments to read`);
    return;
  }
  const adapter = adapterFor(c.provider);
  const account = accountOf(c, await channelToken(c));

  if (!adapter.capabilities().comments && !xPayg) {
    throw new Error(`Unified comments for ${c.provider} are not supported yet.`);
  }
  if (!(await prepareChannel(c, adapter, account, 'comments', job.payload?.on_demand === true))) return;
  if (adapter.listNewReplies) return syncNewReplies(c, adapter, account);

  // Comment sources = the newest posts Sosial published, plus (when the
  // platform lets us enumerate the account timeline) any own post that has
  // replies - comments on posts published outside Sosial belong in the same
  // inbox.
  const targets = await rest<(CommentTarget & { sent_at?: string | null })[]>(
    `/rest/v1/post_targets?channel_id=eq.${encodeURIComponent(c.id)}&provider=eq.${encodeURIComponent(c.provider)}` +
      `&status=eq.sent&remote_id=not.is.null&select=remote_id,remote_url,post_id,sent_at` +
      `&order=sent_at.desc.nullslast&limit=${COMMENTS_POSTS_PER_SWEEP}`,
  );
  // A post deleted on the network through Sosial stays in post_targets as
  // history, but its comment thread no longer exists.
  const deletedRows = await rest<{ external_id: string }[]>(
    `/rest/v1/channel_posts?channel_id=eq.${encodeURIComponent(c.id)}&deleted_at=not.is.null&select=external_id`,
  ).catch(() => [] as { external_id: string }[]);
  const deletedRemoteIds = new Set((deletedRows ?? []).map((r) => String(r.external_id)));

  const remoteIds = new Set<string>();
  const fromPlatform = new Map<string, OwnPost>();
  const counts = new Map<string, number>();
  const postedAt = new Map<string, string>();
  for (const t of targets ?? []) {
    const id = String(t.remote_id ?? '');
    if (!id || deletedRemoteIds.has(id)) continue;
    // A TikTok publish id alone (p_pub_url~…, v_pub_url~…) means TikTok gave the
    // post no public id (private posts): there is no thread to read.
    if (isTikTokPublishIdOnly(id)) continue;
    remoteIds.add(id);
    if (t.sent_at) postedAt.set(id, t.sent_at);
  }
  if (adapter.listOwnPosts) {
    try {
      const own = await adapter.listOwnPosts(account, COMMENTS_POSTS_PER_SWEEP);
      for (const p of own) {
        fromPlatform.set(p.externalId, p);
        counts.set(p.externalId, p.commentCount);
        if (p.postedAt) postedAt.set(p.externalId, p.postedAt);
        if (p.commentCount > 0) remoteIds.add(p.externalId);
      }
    } catch (e: any) {
      warn(`sync_comments channel ${channelId}: own posts unavailable (${String(e?.message ?? e).slice(0, 120)})`);
    }
  }
  // An on-demand refresh may name one post. Read it even if its normal
  // cadence would skip it, but never resurrect a post deleted in Sosial.
  const focusPost = String(job.payload?.post_id ?? '').trim().slice(0, 200);
  if (focusPost && !deletedRemoteIds.has(focusPost) && !isTikTokPublishIdOnly(focusPost)) {
    remoteIds.add(focusPost);
  }
  // Instagram's count can trail a new comment, so an account with an
  // auto-reply rule also has its newest posts read when the count sits still.
  const instagramRecheckable = c.provider === 'instagram' && fromPlatform.size > 0
    && (await hasCommentRule(c.workspace_id, c.id).catch(() => false))
    ? [...fromPlatform.keys()].filter((id) => !deletedRemoteIds.has(id))
    : [];
  // Threads only says "has replies", so keep the newest young posts on a
  // tighter 5-minute recheck.
  const threadRecheckable = c.provider === 'threads'
    ? [...fromPlatform.keys()].filter((id) => !deletedRemoteIds.has(id))
    : [];
  const recheckable = [...new Set([...instagramRecheckable, ...threadRecheckable])];
  if (!remoteIds.size && !recheckable.length) { debug(`sync_comments channel ${channelId}: no posts`); return; }

  // Read only threads that can have changed: the count moved, or (where the
  // count can't tell) the post is due by age. Every sweep used to read every
  // thread, which used up Instagram's hourly calls and YouTube's daily quota.
  const stored = await threadRows(c.id, [...new Set([...remoteIds, ...recheckable])]);
  const covers = COUNT_COVERS_REPLIES.has(c.provider);
  const onDemand = job.payload?.on_demand === true;
  const due = [...remoteIds].filter((id) => {
    if (focusPost && id === focusPost) return true;
    const row = stored.get(id);
    return threadNeedsRead({
      count: counts.has(id) ? counts.get(id)! : null,
      storedCount: row?.comment_count ?? null,
      syncedAt: row?.comments_synced_at ?? null,
      postedAt: postedAt.get(id) ?? row?.posted_at ?? null,
      countCoversReplies: covers,
      onDemand,
    });
  });
  const rechecks = new Set(
    [
      ...recheckDue(instagramRecheckable.map((id) => ({
        id,
        postedAt: postedAt.get(id),
        syncedAt: stored.get(id)?.comments_synced_at,
      }))),
      ...threadRecheckDue(threadRecheckable.map((id) => ({
        id,
        postedAt: postedAt.get(id),
        syncedAt: stored.get(id)?.comments_synced_at,
      }))),
    ].filter((id) => !due.includes(id)),
  );
  due.push(...rechecks);
  debug(`sync_comments channel ${channelId}: ${remoteIds.size} threads, ${due.length} to read${onDemand || focusPost ? ' (refresh)' : ''}`);
  if (!due.length) return;

  // What each thread is about, cached before the per-thread reads so a
  // comment failure still leaves the strip drawable. Posts published outside
  // Sosial have no post_targets row, so they are passed through bare.
  const targetByRemote = new Map<string, CommentTarget>();
  for (const t of targets ?? []) {
    const id = String(t.remote_id ?? '');
    if (id) targetByRemote.set(id, t);
  }
  await cachePostContext(
    c,
    due.map((id) => targetByRemote.get(id) ?? { remote_id: id }),
    fromPlatform,
  );

  let failed = 0;
  let firstError: unknown = null;
  const read: { external_id: string; comment_count: number | null }[] = [];
  for (const remoteId of due) {
    // A usage header said the window is nearly full: stop here. The rest
    // stays due and is read after the backoff.
    if (budgetSpent()) break;
    let flat: NormalizedComment[];
    try {
      let page = await adapter.listComments(account, remoteId, null);
      flat = page.items;
      // A recheck is one call: the first page only.
      if (page.cursor && !rechecks.has(remoteId)) { // one extra page — existing threads don't grow that fast
        const more = await adapter.listComments(account, remoteId, page.cursor);
        flat = flat.concat(more.items);
      }
    } catch (e: any) {
      // Every other thread would be refused the same way, and retrying the
      // job cannot add the scope. Publishing is unaffected, so the channel
      // stays connected.
      if (e instanceof MissingScope) {
        await restPatch('connected_channels', c.id, {
          metadata: { ...(c.metadata ?? {}), commentsBlocked: true, commentsBlockedAt: new Date().toISOString() },
          last_error: e.message,
        });
        warn(`sync_comments channel ${channelId}: ${c.provider} token lacks the comments scope, needs a reconnect, backing off 24h`);
        return;
      }
      // A step on the platform side (VK key without wall rights...): every
      // thread fails the same way until the user takes it.
      if (e instanceof SetupNeeded) {
        await markThreadsRead(c, read);
        await noteSetup(c, 'comments', e.message);
        return;
      }
      // A post deleted on the platform (or one we lost access to) must not
      // kill the sweep for every other thread on the channel.
      failed++;
      firstError ??= e;
      warn(`sync_comments channel ${channelId}: post ${remoteId} unreadable (${String(e?.message ?? e).slice(0, 120)})`);
      continue;
    }
    const added = await storeComments(c, remoteId, flat);
    read.push({
      external_id: remoteId,
      comment_count: counts.has(remoteId) ? counts.get(remoteId)! : stored.get(remoteId)?.comment_count ?? null,
    });
    debug(`sync_comments channel ${channelId} post ${remoteId}: ${flat.length} seen, ${added} new`);
  }
  await markThreadsRead(c, read);
  if (c.metadata?.commentsBlocked && read.length) {
    const { commentsBlocked: _blocked, commentsBlockedAt: _blockedAt, ...restMeta } = c.metadata;
    await restPatch('connected_channels', c.id, { metadata: restMeta, last_error: null });
  }

  // Nothing readable at all is an auth/permission failure, not a dead post.
  if (failed && failed === due.length) throw firstError;
}


/* ------------------------------- send_message ----------------------------- */

/** Queued auto-replies re-check the world at send time (p115). */
async function passAutoSendGate(job: Job, label: string): Promise<boolean> {
  // Zap replies and DMs (p300): approved by a person or sent by autopilot,
  // both re-checked here (undone, answered by a teammate, paused...).
  const zapId = typeof job.payload?.zap_action_id === 'string' ? job.payload.zap_action_id : '';
  if (zapId) {
    if (!(await zapSendAllowed(zapId))) {
      info(`${label} Zap ${zapId} held`);
      return false;
    }
    return true;
  }
  // Automatic AI replies (p203) re-check too. A person-approved draft
  // (ai_draft_id without ai_auto) is sent as the person asked.
  const draftId = typeof job.payload?.ai_draft_id === 'string' ? job.payload.ai_draft_id : '';
  if (draftId && job.payload?.ai_auto === true) {
    const gate = await aiAutoSendAllowed(draftId);
    if (!gate.ok) {
      info(`${label} AI reply ${draftId} held: ${gate.reason ?? 'blocked'}`);
      return false;
    }
  }
  const eventId = typeof job.payload?.auto_event_id === 'string' ? job.payload.auto_event_id : '';
  if (!eventId) return true;
  const gate = await autoReplySendAllowed(eventId);
  if (!gate.ok) {
    info(`${label} auto-reply ${eventId} canceled: ${gate.reason ?? 'blocked'}`);
    return false;
  }
  return true;
}

export async function handleSendMessage(job: Job): Promise<void> {
  const channelId = String(job.payload?.channel_id ?? '');
  const conversationId = String(job.payload?.conversation_id ?? '');
  const text = String(job.payload?.text ?? '');
  const file = job.payload?.file as ChatFile | undefined;
  const template = job.payload?.template as TemplateJob | undefined;
  const reaction = job.payload?.reaction as { message: string; emoji: string } | undefined;
  if (!channelId || !conversationId || (!text && !file && !reaction)) {
    throw new Error(`job ${job.id}: send_message needs channel_id + conversation_id + text`);
  }
  if (!(await passAutoSendGate(job, 'send_message'))) return;
  debug(`send_message conversation ${conversationId} (job ${job.id})`);

  const rows = await rest<any[]>(
    `/rest/v1/conversations?id=eq.${encodeURIComponent(conversationId)}&select=id,external_id,participant_external_id,channel_id,platform,workspace_id`,
  );
  const conv = rows?.[0];
  if (!conv) throw new Error('Conversation no longer exists.');
  if (conv.platform === 'whatsapp') {
    if (reaction) return reactWhatsapp(String(conv.channel_id), reaction);
    if (template) return sendTemplate(job, conversationId, String(conv.channel_id), text, template, file);
    return sendWhatsapp(job, conversationId, String(conv.channel_id), text, file, typeof job.payload?.reply_to === 'string' ? job.payload.reply_to : undefined);
  }
  if (!text || template) throw new Error('Files, templates and reactions can only be sent on WhatsApp.');
  const c = await loadChannel(String(conv.channel_id));
  if (!c) throw new Error('Channel disconnected.');
  if (c.status && c.status !== 'connected') {
    throw new Error('This channel is inactive. Switch it on in Connect to use it.');
  }
  const adapter = adapterFor(c.provider);
  const account = accountOf(c, await channelToken(c));

  const attachmentUrls = Array.isArray(job.payload?.attachment_urls)
    ? (job.payload.attachment_urls as unknown[]).filter((u): u is string => typeof u === 'string')
    : undefined;
  const res = await adapter.sendMessage(
    account,
    String(conv.external_id),
    { text, attachmentUrls },
    conv.participant_external_id ? String(conv.participant_external_id) : null,
  );

  await restInsert('messages', [{
    conversation_id: conv.id,
    external_id: res.externalId || null,
    direction: 'out',
    body: text,
    attachments: (attachmentUrls ?? []).map((url) => ({ url })),
    sent_at: res.sentAt,
    status: 'sent',
  }], { onConflict: 'conversation_id,external_id' });
  await restPatch('conversations', conv.id, { last_message_at: res.sentAt, cursor: null });
}

/* ------------------------------- reply_comment ---------------------------- */

export async function handleReplyComment(job: Job): Promise<void> {
  const channelId = String(job.payload?.channel_id ?? '');
  const commentId = String(job.payload?.comment_id ?? '');
  const text = String(job.payload?.text ?? '');
  if (!channelId || !commentId || !text) {
    throw new Error(`job ${job.id}: reply_comment needs channel_id + comment_id + text`);
  }
  if (!(await passAutoSendGate(job, 'reply_comment'))) return;
  debug(`reply_comment comment ${commentId} (job ${job.id})`);

  const commentRows = await rest<any[]>(
    `/rest/v1/comments?id=eq.${encodeURIComponent(commentId)}&select=id,external_id,external_post_id,platform,channel_id,workspace_id,kind`,
  );
  const cm = commentRows?.[0];
  if (!cm) throw new Error('Comment no longer exists.');
  const c = await loadChannel(String(cm.channel_id));
  if (!c) throw new Error('Channel disconnected.');
  if (c.status && c.status !== 'connected') {
    throw new Error('This channel is inactive. Switch it on in Connect to use it.');
  }
  const adapter = adapterFor(c.provider);
  if (cm.kind === 'mention' && adapter.mentionReplyUnavailable) {
    warn(`reply_comment ${commentId}: ${adapter.mentionReplyUnavailable}`);
    await restPatch('comments', cm.id, {
      reply_status: 'failed',
      reply_error: String(adapter.mentionReplyUnavailable).slice(0, 500),
    }).catch(() => undefined);
    return;
  }
  const account = accountOf(c, await channelToken(c));

  let res: { externalId?: string | null; sentAt: string };
  try {
    res = await adapter.replyToComment(
      account,
      String(cm.external_id),
      { text },
      cm.external_post_id ? String(cm.external_post_id) : null,
    );
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (Number(job.attempts) >= Number(job.max_attempts)) {
      await restPatch('comments', cm.id, {
        reply_status: 'failed',
        reply_error: message.slice(0, 500),
      }).catch(() => undefined);
    }
    throw e;
  }
  // Store our reply in the same thread so the feed shows what was sent (and
  // it survives the next sweep, which sees it as an is_own comment).
  if (res.externalId) {
    const added = await restInsert('comments', [{
      workspace_id: cm.workspace_id,
      channel_id: c.id,
      platform: c.provider,
      external_post_id: cm.external_post_id,
      external_id: res.externalId,
      parent_external_id: String(cm.external_id),
      author_name: c.handle ?? c.display_name ?? null,
      author_avatar: (c.metadata as any)?.avatar ?? null,
      body: text,
      created_at: res.sentAt,
      is_own: true,
      status: 'replied',
    }], { onConflict: 'workspace_id,platform,external_id' });
    // Google keeps one answer per review and a new one replaces it under the
    // same id: show the text that is live now.
    if (!added.length) {
      await rest(
        `/rest/v1/comments?workspace_id=eq.${encodeURIComponent(c.workspace_id)}&platform=eq.${encodeURIComponent(c.provider)}&external_id=eq.${encodeURIComponent(res.externalId)}`,
        { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ body: text, created_at: res.sentAt }) },
      ).catch(() => undefined);
    }
  }
  const sentAt = res.sentAt || new Date().toISOString();
  await restPatch('comments', cm.id, {
    status: 'replied',
    synced_at: new Date().toISOString(),
    reply_status: 'sent',
    reply_sent_at: sentAt,
    reply_external_id: res.externalId ?? null,
    reply_error: null,
  });
  info(`reply_comment comment ${cm.id}: replied on ${c.provider}`);
}

/* ----------------------------- moderate_comment --------------------------- */

/** Hide or unhide someone else's comment on the platform (Facebook Pages and
 *  Instagram only; the others expose no hide). The row follows the platform:
 *  hidden while hidden, back to new when shown again. */
export async function handleModerateComment(job: Job): Promise<void> {
  const commentId = String(job.payload?.comment_id ?? '');
  const hide = job.payload?.hide !== false;
  if (!commentId) throw new Error(`job ${job.id}: moderate_comment needs comment_id`);
  debug(`moderate_comment comment ${commentId} hide=${hide} (job ${job.id})`);

  const commentRows = await rest<any[]>(
    `/rest/v1/comments?id=eq.${encodeURIComponent(commentId)}&select=id,external_id,external_post_id,channel_id,is_own`,
  );
  const cm = commentRows?.[0];
  if (!cm) throw new Error('Comment no longer exists.');
  if (cm.is_own) throw new Error('Your own replies cannot be hidden.');
  const c = await loadChannel(String(cm.channel_id));
  if (!c) throw new Error('Channel disconnected.');
  const account = accountOf(c, await channelToken(c));
  const externalId = String(cm.external_id);
  const adapter = adapterFor(c.provider);

  if (adapter.setCommentHidden) {
    await adapter.setCommentHidden(
      account,
      externalId,
      hide,
      cm.external_post_id ? String(cm.external_post_id) : null,
    );
  } else if (c.provider === 'facebook') {
    await (hide ? facebookCommentExtras.hide(account, externalId) : facebookCommentExtras.unhide(account, externalId));
  } else if (c.provider === 'instagram') {
    await (hide ? instagramCommentExtras.hide(account, externalId) : instagramCommentExtras.unhide(account, externalId));
  } else {
    throw new Error(`Hiding comments is not supported on ${c.provider}.`);
  }
  await restPatch('comments', cm.id, { status: hide ? 'hidden' : 'new', synced_at: new Date().toISOString() });
  info(`moderate_comment comment ${cm.id}: ${hide ? 'hidden' : 'unhidden'} on ${c.provider}`);
}

/* ----------------------- DM the commenter / new DM (p251) ----------------------- */

/** Network blips worth a retry; anything else is the platform saying no,
 *  which a retry would only repeat (and a DM must never be sent twice). */
export function transientSendError(msg: string): boolean {
  return /\b(429|5\d\d)\b|timed? ?out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|fetch failed|socket hang up/i.test(msg);
}

/** File a DM that opened a thread, so it shows in the inbox before the next sweep. */
async function fileDirect(c: DbChannel, res: DirectResult, text: string): Promise<string | null> {
  if (!res.conversation?.externalId) return null;
  const rows = await rest<any[]>('/rest/v1/conversations?on_conflict=workspace_id,platform,external_id', {
    method: 'POST',
    headers: { Prefer: 'return=representation,resolution=merge-duplicates' },
    body: JSON.stringify([{
      workspace_id: c.workspace_id,
      channel_id: c.id,
      platform: c.provider,
      external_id: res.conversation.externalId,
      participant_external_id: res.conversation.participantExternalId ?? null,
      participant_name: res.conversation.participantName,
      ...(res.conversation.participantAvatar ? { participant_avatar: res.conversation.participantAvatar } : {}),
      last_message_at: res.sentAt,
      synced_at: new Date().toISOString(),
    }]),
  });
  const convId = rows?.[0]?.id ? String(rows[0].id) : null;
  if (!convId) return null;
  await restInsert('messages', [{
    conversation_id: convId,
    external_id: res.externalId || null,
    direction: 'out',
    body: text,
    attachments: [],
    sent_at: res.sentAt,
    status: 'sent',
  }], { onConflict: 'conversation_id,external_id' });
  return convId;
}

/** Payload { comment_id, text } (+ auto_event_id / auto_dm_event_id from auto-replies). */
export async function handleSendPrivateReply(job: Job): Promise<void> {
  const commentId = String(job.payload?.comment_id ?? '');
  const text = String(job.payload?.text ?? '').trim();
  if (!commentId || !text) throw new Error(`job ${job.id}: send_private_reply needs comment_id + text`);
  if (!(await passAutoSendGate(job, 'send_private_reply'))) return;
  const dmEvent = typeof job.payload?.auto_dm_event_id === 'string' ? job.payload.auto_dm_event_id : '';
  if (dmEvent) {
    const gate = await autoDmAllowed(dmEvent);
    if (!gate.ok) {
      if (gate.wait) {
        const waitMs = Math.max(1000, Math.min(gate.waitMs ?? 5000, 3_600_000));
        const runAt = new Date(Date.now() + waitMs).toISOString();
        await deferJob(job.id, runAt);
        info(`send_private_reply auto DM ${dmEvent} waiting until ${runAt}: ${gate.reason ?? 'waiting'}`);
      } else {
        info(`send_private_reply auto DM ${dmEvent} held: ${gate.reason ?? 'blocked'}`);
      }
      return;
    }
  }

  const rows = await rest<any[]>(
    `/rest/v1/comments?id=eq.${encodeURIComponent(commentId)}&select=id,external_id,author_external_id,author_name,channel_id,platform,private_reply_at,kind`,
  );
  const cm = rows?.[0];
  if (!cm) throw new Error('Comment no longer exists.');
  // Meta allows one private reply per comment; never send a second.
  if (cm.private_reply_at && (cm.platform === 'facebook' || cm.platform === 'instagram')) {
    info(`send_private_reply ${commentId}: already sent`);
    return;
  }
  // A Meta private reply answers a comment; a post that tags the account
  // is not one, so Meta would refuse it. Say so instead of trying.
  if (cm.kind === 'mention' && (cm.platform === 'facebook' || cm.platform === 'instagram')) {
    await restPatch('comments', String(cm.id), {
      private_reply_error: 'Facebook and Instagram only allow private replies to comments, not to posts that tag you. Message them from the app instead.',
    }).catch(() => undefined);
    return;
  }
  const c = await loadChannel(String(cm.channel_id));
  if (!c) {
    await restPatch('comments', commentId, { private_reply_error: 'The channel is disconnected. Reconnect it in Connect.' });
    return;
  }
  if (c.status && c.status !== 'connected') {
    await restPatch('comments', commentId, { private_reply_error: 'This channel is inactive. Switch it on in Connect to use it.' });
    return;
  }
  const adapter = adapterFor(c.provider);
  if (!adapter.messageCommenter) {
    await restPatch('comments', commentId, { private_reply_error: 'This network does not let Sosial message the people who comment.' });
    return;
  }
  let res: DirectResult;
  try {
    res = await adapter.messageCommenter(accountOf(c, await channelToken(c)), {
      externalId: String(cm.external_id),
      authorExternalId: cm.author_external_id ? String(cm.author_external_id) : null,
      authorName: cm.author_name ? String(cm.author_name) : null,
    }, { text });
  } catch (e: any) {
    const msg = String(e?.message ?? e).slice(0, 500);
    // A try that will be repeated is still "sending": saying "failed" now would
    // invite a second message.
    const retry = transientSendError(msg);
    if (!retry || job.attempts >= job.max_attempts) {
      await restPatch('comments', commentId, { private_reply_error: msg });
    }
    if (retry) throw e;
    warn(`send_private_reply ${commentId}: ${msg}`);
    return;
  }
  // Sent: the bookkeeping below must never trigger a retry (a second DM).
  try {
    await restPatch('comments', commentId, { private_reply_at: res.sentAt, private_reply_error: null });
    await fileDirect(c, res, text);
  } catch (e: any) {
    warn(`send_private_reply ${commentId}: sent, but filing failed (${String(e?.message ?? e).slice(0, 160)})`);
  }
}

/** Payload { request_id }: a row in direct_message_requests. */
export async function handleStartConversation(job: Job): Promise<void> {
  const requestId = String(job.payload?.request_id ?? '');
  if (!requestId) throw new Error(`job ${job.id}: start_conversation needs request_id`);
  const rows = await rest<any[]>(
    `/rest/v1/direct_message_requests?id=eq.${encodeURIComponent(requestId)}&select=id,channel_id,recipient,body,status`,
  );
  const req = rows?.[0];
  if (!req || req.status !== 'queued') return;
  const fail = (error: string) => restPatch('direct_message_requests', requestId, { status: 'failed', error: error.slice(0, 500) });

  const c = await loadChannel(String(req.channel_id));
  if (!c) return void (await fail('The channel is disconnected. Reconnect it in Connect.'));
  if (c.status && c.status !== 'connected') {
    return void (await fail('This channel is inactive. Switch it on in Connect to use it.'));
  }
  const adapter = adapterFor(c.provider);
  if (!adapter.startConversation) {
    return void (await fail(adapter.startUnavailable ?? 'This network does not let Sosial start new direct messages.'));
  }
  let res: DirectResult;
  try {
    res = await adapter.startConversation(accountOf(c, await channelToken(c)), String(req.recipient), { text: String(req.body) });
  } catch (e: any) {
    const msg = String(e?.message ?? e);
    if (transientSendError(msg)) throw e;
    return void (await fail(msg));
  }
  try {
    const convId = await fileDirect(c, res, String(req.body));
    await restPatch('direct_message_requests', requestId, {
      status: 'sent', sent_at: res.sentAt, error: null, conversation_id: convId,
    });
  } catch (e: any) {
    warn(`start_conversation ${requestId}: sent, but filing failed (${String(e?.message ?? e).slice(0, 160)})`);
    await restPatch('direct_message_requests', requestId, { status: 'sent', sent_at: res.sentAt, error: null }).catch(() => undefined);
  }
}

/* ------------------------------ mentions (p251) ------------------------------ */

const MENTIONS_EVERY_MS = 60 * 60 * 1000;
const MENTIONS_BACKOFF_MS = 24 * 60 * 60 * 1000;

/**
 * Posts elsewhere that mention or tag the account, filed as comments with
 * kind 'mention' (their own thread, keyed by the mentioning post). Runs after
 * the comments sweep at most once an hour per channel; a refusal (missing
 * permission) is noted on the channel and retried a day later.
 */
export async function sweepMentions(channelId: string, onDemand = false): Promise<number> {
  const c = await loadChannel(channelId);
  if (!c || (c.status && c.status !== 'connected')) return 0;
  const adapter = adapterFor(c.provider);
  if (!adapter.listMentions) return 0;
  const meta = (c.metadata ?? {}) as Record<string, any>;
  const last = Date.parse(String(meta.mentionsCheckedAt ?? '')) || 0;
  const wait = meta.mentionsError ? MENTIONS_BACKOFF_MS : MENTIONS_EVERY_MS;
  if (!onDemand && Date.now() - last < wait) return 0;

  let page;
  try {
    page = await adapter.listMentions(accountOf(c, await channelToken(c)), meta.mentionsCursor ? String(meta.mentionsCursor) : null);
  } catch (e: any) {
    const msg = String(e?.message ?? e).slice(0, 300);
    warn(`sync_mentions ${c.provider} ${c.id}: ${msg}`);
    await patchMetadata(c, { mentionsCheckedAt: new Date().toISOString(), mentionsError: msg });
    return 0;
  }
  let saved = 0;
  if (page.items.length) {
    const added = await restInsert<any>('comments', page.items.map((m) => ({
      workspace_id: c.workspace_id,
      channel_id: c.id,
      platform: c.provider,
      kind: 'mention',
      external_post_id: m.postId,
      external_id: m.externalId,
      parent_external_id: null,
      author_name: m.authorName,
      author_avatar: m.authorAvatar,
      author_external_id: m.authorExternalId ?? null,
      body: m.body,
      created_at: m.createdAt,
      is_own: false,
      status: 'new',
    })), { onConflict: 'workspace_id,platform,external_id' });
    saved = added.length;
  }
  await patchMetadata(
    c,
    { mentionsCheckedAt: new Date().toISOString(), ...(page.newestId ? { mentionsCursor: page.newestId } : {}) },
    ['mentionsError'],
  );
  if (saved) info(`sync_mentions ${c.provider} ${c.id}: ${saved} new`);
  return saved;
}

/** Job sync_mentions { channel_id, on_demand? }. */
export async function handleSyncMentions(job: Job): Promise<void> {
  const channelId = String(job.payload?.channel_id ?? '');
  if (!channelId) throw new Error(`job ${job.id}: sync_mentions needs channel_id`);
  await sweepMentions(channelId, job.payload?.on_demand === true);
}

/** TikTok returns only a publish id (no video id) for posts that are not public. */
export function isTikTokPublishIdOnly(id: string): boolean {
  return /^[a-z]_pub_[a-z]+~/i.test(id) && !id.includes(',');
}

/**
 * X adapter: publishing analytics always; DMs, replies and mentions only with
 * the X inbox switch on (X_INBOX=1, see ../xInbox.ts).
 *
 * The hosted service leaves the switch off (X bills every post and DM the API
 * returns), so there X is publishing and analytics only: the inbox methods
 * refuse and the sync, auto-reply and edge-function gates skip X. Self-hosted
 * installs turn it on and pay X themselves.
 *
 * DMs: https://docs.x.com/x-api/direct-messages/manage/introduction
 * Scopes: tweet.read tweet.write users.read offline.access media.write, plus
 * dm.read dm.write when the switch is on (web lib/oauth.ts).
 * Limits: 1,000 DMs/24h (individual), and messaging needs an X API plan that
 * includes it, surfaced at runtime as plain-language errors.
 *
 * v2 shapes: a DM event carries `text`, `sender_id`, `dm_conversation_id` and
 * `attachments.media_keys`, NOT the v1.1 `message_create.message_data` blob.
 */
import { xInboxEnabled } from '../xInbox';
import { httpJson, httpError, withParams } from './http';
import { isoDate, mediaKind, previewText } from './postPreview';
import type {
  Account, Page, NormalizedConversation, NormalizedMessage, NormalizedComment,
  SendResult, Capabilities, InboxAdapter, DirectResult, OwnPost, NewReply,
} from './types';

const X = 'https://api.x.com/2';
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

const DM_FIELDS = 'id,text,event_type,created_at,dm_conversation_id,sender_id,participant_ids,attachments';
const DM_EXPANSIONS = 'sender_id,attachments.media_keys';
const USER_FIELDS = 'name,username,profile_image_url';

/** X names 1:1 conversations after the two participant ids, sorted. */
const expectedConvoId = (meId: string, otherId: string): string => {
  const [a, b] = [meId, otherId].sort();
  return `${a}-${b}`;
};

interface XEvent {
  id: string;
  event_type: string;
  created_at?: string;
  text?: string;
  dm_conversation_id?: string;
  sender_id?: string;
  participant_ids?: string[];
  attachments?: { media_keys?: string[] };
  /** v1.1 left-overs, kept as a fallback for older payloads. */
  conversation_id?: string;
  message_create?: { sender_id?: string; message_data?: { text?: string; attachments?: { media_ids?: string[] } } };
}

interface XUser { id: string; name?: string; username?: string; profile_image_url?: string }

interface DmPage {
  events: XEvent[];
  cursor: string | null;
  mediaUrls: Map<string, string>;
  users: Map<string, XUser>;
}

function readPage(data: any): DmPage {
  const media = new Map<string, string>();
  for (const m of Array.isArray(data?.includes?.media) ? data.includes.media : []) {
    const url = m?.url ?? m?.preview_image_url;
    if (m?.media_key && typeof url === 'string') media.set(String(m.media_key), url);
  }
  const users = new Map<string, XUser>();
  for (const u of Array.isArray(data?.includes?.users) ? data.includes.users : []) {
    if (u?.id) users.set(String(u.id), u);
  }
  return {
    events: Array.isArray(data?.data) ? data.data : [],
    cursor: data?.meta?.next_token ?? null,
    mediaUrls: media,
    users,
  };
}

/** DM events read on a routine sweep. Only the head matters there (a new
 *  message is always the newest event); older conversations are already
 *  stored, and every event returned counts against the account's reads. */
const DM_HEAD_EVENTS = 25;

/** One paged read of the account's DM events (newest first), used to collage
 *  the conversation list (X has no working conversation list on most tiers). */
async function dmEventsPage(account: Account, cursor: string | null): Promise<DmPage> {
  const url = withParams(`${X}/dm_events`, {
    event_types: 'MessageCreate',
    'dm_event.fields': DM_FIELDS,
    expansions: DM_EXPANSIONS,
    'user.fields': USER_FIELDS,
    'media.fields': 'url,preview_image_url',
    max_results: cursor ? 100 : DM_HEAD_EVENTS,
    ...(cursor ? { pagination_token: cursor } : {}),
  });
  const r = await httpJson({ url, provider: 'x', headers: auth(account.token) });
  if (r.status === 403) {
    throw httpError('X messages', {
      error: {
        message: 'X refused the DM read (403): the account needs the paid tier that includes messaging, or dm.read is missing. Reconnect the X channel, then check the X dashboard.',
      },
    }, r.status);
  }
  if (r.status !== 200 && r.status !== 201) throw httpError('X messages', r.data, r.status);
  return readPage(r.data);
}

/** Messages inside one conversation: proper per-thread pagination instead of
 *  filtering the global event feed (which silently lost older messages). */
async function dmConvoPage(account: Account, convoId: string, cursor: string | null): Promise<DmPage> {
  const url = withParams(`${X}/dm_conversations/${encodeURIComponent(convoId)}/dm_events`, {
    'dm_event.fields': DM_FIELDS,
    expansions: DM_EXPANSIONS,
    'user.fields': USER_FIELDS,
    'media.fields': 'url,preview_image_url',
    max_results: 100,
    ...(cursor ? { pagination_token: cursor } : {}),
  });
  const r = await httpJson({ url, provider: 'x', headers: auth(account.token) });
  if (r.status !== 200 && r.status !== 201) throw httpError('X messages', r.data, r.status);
  return readPage(r.data);
}

/** First read on a channel with no saved position: just enough to seed it. */
const MENTIONS_FIRST_READ = 20;
/** Pages per sweep when a lot arrived since the last one. */
const MENTIONS_MAX_PAGES = 3;

const commentOf = (c: any, users: Map<string, any>, meId: string): NormalizedComment => {
  const u = users.get(String(c.author_id));
  const refs = Array.isArray(c?.referenced_tweets) ? c.referenced_tweets : [];
  const replied = refs.find((ref: any) => ref?.type === 'replied_to');
  return {
    externalId: String(c.id),
    parentExternalId: replied?.id ? String(replied.id) : null,
    authorName: u?.username ? `@${u.username}` : 'X user',
    authorAvatar: u?.profile_image_url ?? null,
    body: typeof c.text === 'string' ? c.text : '',
    createdAt: c?.created_at ?? new Date().toISOString(),
    isOwn: String(c.author_id) === meId,
  };
};

const eventIdOf = (e: XEvent): string => String(e?.id ?? '');
const convoIdOf = (e: XEvent): string => String(e?.dm_conversation_id ?? e?.conversation_id ?? '');
const senderOf = (e: XEvent): string => String(e?.sender_id ?? e?.message_create?.sender_id ?? '');
const textOf = (e: XEvent): string => {
  if (typeof e?.text === 'string') return e.text;
  const legacy = e?.message_create?.message_data?.text;
  return typeof legacy === 'string' ? legacy : '';
};
const mediaKeysOf = (e: XEvent): string[] => {
  if (Array.isArray(e?.attachments?.media_keys)) return e.attachments.media_keys.map(String);
  const legacy = e?.message_create?.message_data?.attachments?.media_ids;
  return Array.isArray(legacy) ? legacy.map(String) : [];
};

/** Every inbox call goes through this: with the switch off nothing is read
 *  from or sent to X (the sync gates already skip X; this is the backstop). */
function requireInbox(account?: Account): void {
  if (!xInboxEnabled() && !account?.payg) {
    throw new Error('X is publishing and analytics only on this server: comments, replies and messages are off (X_INBOX).');
  }
}

async function xDm(account: Account, otherId: string, name: string, text: string): Promise<DirectResult> {
  const r = await httpJson({
    provider: 'x',
    method: 'POST',
    url: `${X}/dm_conversations/with/${encodeURIComponent(otherId)}/messages`,
    headers: auth(account.token),
    body: { text },
  });
  if (r.status === 403) {
    throw new Error('X refused the DM (403): this person does not accept DMs from you, or dm.write or the paid tier is missing.');
  }
  if (r.status !== 200 && r.status !== 201) throw httpError('X send', r.data, r.status);
  return {
    externalId: String(r.data?.data?.dm_event_id ?? r.data?.data?.id ?? ''),
    sentAt: new Date().toISOString(),
    // X conversations are keyed by the other person's id (see listConversations).
    conversation: { externalId: otherId, participantExternalId: otherId, participantName: name },
  };
}

export const x: InboxAdapter = {
  capabilities(): Capabilities {
    const on = xInboxEnabled();
    return { inbox: on, comments: on, hideComment: false, deleteComment: false };
  },

  async listConversations(account, cursor): Promise<Page<NormalizedConversation>> {
    requireInbox(account);
    const page = await dmEventsPage(account, cursor);
    const seen = new Map<string, NormalizedConversation>();
    for (const e of page.events) {
      const convoId = convoIdOf(e);
      if (!convoId) continue;
      if (seen.has(convoId)) continue;
      const otherId =
        (e.participant_ids ?? []).find((id) => String(id) !== account.externalId) ??
        convoId.split('-').find((part) => part && part !== account.externalId) ??
        senderOf(e);
      const u = page.users.get(String(otherId));
      seen.set(convoId, {
        externalId: String(otherId),
        participantName: u?.username ? `@${u.username}` : u?.name ?? `X user ${otherId}`,
        participantAvatar: u?.profile_image_url ?? null,
        lastMessageAt: e?.created_at ?? new Date().toISOString(),
        // X exposes no read state per conversation; treating incoming events
        // as unread would light the badge forever, so it stays quiet.
        unreadCount: 0,
      });
    }
    return { items: [...seen.values()], cursor: page.cursor };
  },

  async listMessages(account, conversationExternal, cursor): Promise<Page<NormalizedMessage>> {
    requireInbox(account);
    const convoId = expectedConvoId(account.externalId, conversationExternal);
    const page = await dmConvoPage(account, convoId, cursor);
    const items: NormalizedMessage[] = page.events.map((e) => {
      const urls = mediaKeysOf(e)
        .map((id) => page.mediaUrls.get(id))
        .filter((u): u is string => !!u)
        .map((u) => ({ url: u }));
      return {
        externalId: eventIdOf(e),
        direction: senderOf(e) === account.externalId ? 'out' : 'in',
        body: textOf(e),
        attachments: urls,
        sentAt: e?.created_at ?? new Date().toISOString(),
      };
    });
    items.sort((a, z) => a.sentAt.localeCompare(z.sentAt));
    return { items, cursor: page.cursor };
  },

  async sendMessage(account, conversationExternal, content): Promise<SendResult> {
    requireInbox(account);
    const r = await httpJson({
      provider: 'x',
      method: 'POST',
      url: `${X}/dm_conversations/with/${encodeURIComponent(conversationExternal)}/messages`,
      headers: auth(account.token),
      body: content.attachmentUrls?.length
        ? { text: content.text, attachment: { media_id: content.attachmentUrls[0] } }
        : { text: content.text },
    });
    if (r.status === 403) throw httpError('X send', { error: { message: 'X refused the send (403): dm.write or the paid tier is missing. Reconnect the X channel.' } }, r.status);
    if (r.status !== 200 && r.status !== 201) throw httpError('X send', r.data, r.status);
    return {
      externalId: String(r.data?.data?.dm_conversation_id ?? r.data?.data?.id ?? ''),
      sentAt: new Date().toISOString(),
    };
  },

  /** The reply's author, then a DM to them (X DMs are keyed by the person). */
  async messageCommenter(account, comment, content): Promise<DirectResult> {
    requireInbox(account);
    let authorId = comment.authorExternalId ?? '';
    let username = '';
    if (!authorId) {
      const t = await httpJson({
        provider: 'x',
        url: withParams(`${X}/tweets/${encodeURIComponent(comment.externalId)}`, { expansions: 'author_id', 'user.fields': 'username' }),
        headers: auth(account.token),
      });
      authorId = String(t.data?.data?.author_id ?? '');
      username = String(t.data?.includes?.users?.[0]?.username ?? '');
      if (t.status !== 200 || !authorId) throw new Error('X: that reply is gone or its author can no longer be found.');
    }
    return xDm(account, authorId, username ? `@${username}` : comment.authorName ?? `X user ${authorId}`, content.text);
  },

  async startConversation(account, recipient, content): Promise<DirectResult> {
    requireInbox(account);
    const raw = String(recipient ?? '').trim().replace(/^https?:\/\/(?:www\.)?(?:x|twitter)\.com\//i, '').replace(/^@/, '').split(/[/?#]/)[0];
    if (/^\d+$/.test(raw)) return xDm(account, raw, `X user ${raw}`, content.text);
    if (!/^[A-Za-z0-9_]{1,15}$/.test(raw)) throw new Error('X: write a username like @alice.');
    const u = await httpJson({
      provider: 'x',
      url: `${X}/users/by/username/${encodeURIComponent(raw)}`,
      headers: auth(account.token),
    });
    const id = String(u.data?.data?.id ?? '');
    if (u.status !== 200 || !id) throw new Error(`X: no account called @${raw}.`);
    return xDm(account, id, `@${u.data?.data?.username ?? raw}`, content.text);
  },

  /** Your own recent tweets with their public numbers, for analytics on posts
   *  made outside Sosial (always on) and, with the inbox switch on, so replies
   *  to them reach the Comments inbox. Text + first media preview come from
   *  the same read. */
  async listOwnPosts(account, limit): Promise<OwnPost[]> {
    const r = await httpJson({
      provider: 'x',
      url: withParams(`${X}/users/${encodeURIComponent(account.externalId)}/tweets`, {
        max_results: Math.min(100, Math.max(5, limit)),
        exclude: 'retweets,replies',
        'tweet.fields': 'public_metrics,created_at,text,attachments',
        expansions: 'attachments.media_keys',
        'media.fields': 'preview_image_url,url,type',
      }),
      headers: auth(account.token),
    });
    if (r.status !== 200 && r.status !== 201) throw httpError('X posts', r.data, r.status);
    const media = new Map<string, any>(
      (Array.isArray(r.data?.includes?.media) ? r.data.includes.media : [])
        .filter((m: any) => m?.media_key)
        .map((m: any) => [String(m.media_key), m]),
    );
    return (Array.isArray(r.data?.data) ? r.data.data : []).map((t: any) => {
      const first = (t?.attachments?.media_keys ?? [])
        .map((k: string) => media.get(String(k)))
        .find(Boolean);
      return {
        externalId: String(t.id),
        commentCount: Math.max(0, Number(t?.public_metrics?.reply_count ?? 0)),
        url: `https://x.com/i/status/${t.id}`,
        text: previewText(t?.text),
        thumbnail: first?.preview_image_url ?? first?.url ?? null,
        postedAt: isoDate(t?.created_at),
        mediaKind: mediaKind(first?.type),
      };
    });
  },

  async listComments(account, postId, cursor): Promise<Page<NormalizedComment>> {
    requireInbox(account);
    const qs = new URLSearchParams({
      query: `conversation_id:${postId} -is:retweet`,
      max_results: '25',
      'tweet.fields': 'created_at,public_metrics,referenced_tweets',
      expansions: 'author_id',
      'user.fields': USER_FIELDS,
      ...(cursor ? { pagination_token: cursor } : {}),
    });
    const r = await httpJson({ url: `${X}/tweets/search/recent?${qs.toString()}`, provider: 'x', headers: auth(account.token) });
    if (r.status === 403) {
      throw httpError('X comments', { error: { message: 'X refused the comment read (403): this app needs read access on the X API tier. Check the X dashboard.' } }, r.status);
    }
    if (r.status !== 200 && r.status !== 201) throw httpError('X comments', r.data, r.status);
    const users = new Map<string, any>((r.data?.includes?.users ?? []).map((u: any) => [String(u.id), u]));
    const items: NormalizedComment[] = (r.data?.data ?? [])
      // The root tweet comes back with its own thread; replies we posted are
      // kept but flagged as ours so the UI can render them as "You".
      .filter((c: any) => String(c.id) !== postId)
      .map((c: any) => commentOf(c, users, account.externalId));
    return { items, cursor: r.data?.meta?.next_token ?? null };
  },

  /**
   * Replies since the last sweep, from the account's mentions timeline (a
   * reply always mentions the account it answers). One read per sweep, and
   * X only bills the posts it returns, so a quiet account costs nothing.
   * The per-thread search (listComments) read up to 20 threads every sweep
   * and billed every reply each time, new or not.
   */
  async listNewReplies(account, sinceId) {
    requireInbox(account);
    const meId = account.externalId;
    const items: NewReply[] = [];
    let newestId: string | null = null;
    let cursor: string | null = null;
    for (let page = 0; page < (sinceId ? MENTIONS_MAX_PAGES : 1); page++) {
      const r: { status: number; data: any } = await httpJson({
        provider: 'x',
        url: withParams(`${X}/users/${encodeURIComponent(meId)}/mentions`, {
          max_results: sinceId ? 100 : MENTIONS_FIRST_READ,
          'tweet.fields': 'created_at,conversation_id,in_reply_to_user_id,referenced_tweets,author_id',
          expansions: 'author_id',
          'user.fields': USER_FIELDS,
          since_id: sinceId ?? undefined,
          pagination_token: cursor ?? undefined,
        }),
        headers: auth(account.token),
      });
      if (r.status === 403) {
        throw httpError('X comments', { error: { message: 'X refused the replies read (403): this app needs read access on the X API tier. Check the X dashboard.' } }, r.status);
      }
      if (r.status !== 200 && r.status !== 201) throw httpError('X comments', r.data, r.status);
      if (page === 0) newestId = r.data?.meta?.newest_id ? String(r.data.meta.newest_id) : null;
      const users = new Map<string, any>((r.data?.includes?.users ?? []).map((u: any) => [String(u.id), u]));
      for (const t of Array.isArray(r.data?.data) ? r.data.data : []) {
        const postId = String(t?.conversation_id ?? '');
        if (!postId || String(t.id) === postId) continue; // a fresh post mentioning us, not a reply
        const c = commentOf(t, users, meId);
        items.push({
          ...c,
          postId,
          directToRoot: String(t?.in_reply_to_user_id ?? '') === meId && c.parentExternalId === postId,
        });
      }
      cursor = r.data?.meta?.next_token ?? null;
      if (!cursor) break;
    }
    return { items, newestId };
  },

  async replyToComment(account, commentId, content): Promise<SendResult> {
    requireInbox(account);
    const r = await httpJson({
      provider: 'x',
      method: 'POST',
      url: `${X}/tweets`,
      headers: auth(account.token),
      body: {
        text: content.text,
        ...(commentId ? { reply: { in_reply_to_tweet_id: commentId } } : {}),
      },
    });
    if (r.status === 403) throw httpError('X reply', { error: { message: 'X refused the reply (403): tweet.write is missing, or the app has no write access on this tier. Reconnect the X channel.' } }, r.status);
    if (r.status !== 200 && r.status !== 201) throw httpError('X reply', r.data, r.status);
    return { externalId: String(r.data?.data?.id ?? ''), sentAt: new Date().toISOString() };
  },
};

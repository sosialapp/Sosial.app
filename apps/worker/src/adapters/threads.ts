/**
 * Threads adapter — comments/replies only. The Threads API exposes no
 * messaging endpoints, so the DM tab stays off and only comments sync.
 * Official endpoints:
 *   Posts:    GET  /<threads-user-id>/threads
 *   Replies:  GET  /<media-id>/replies
 *   Ours:     GET  /<threads-user-id>/replies  (our replies on others' posts)
 *   Reply:    POST /<threads-user-id>/threads (reply_to_id) → threads_publish
 *   Docs:     https://developers.facebook.com/docs/threads
 *
 * Own replies are kept and flagged `isOwn`, the same as Instagram/Facebook, so
 * a thread reads like the platform thread. `/{post}/replies` only returns the
 * first level, so comments that advertise children get one extra fetch.
 */
import { httpJson, withParams } from './http';
import { isoTime } from './graph';
import { isoDate, mediaKind, previewText } from './postPreview';
import { publishOne } from '../threads';
import type {
  Account, Page, NormalizedConversation, NormalizedMessage, NormalizedComment,
  SendResult, Capabilities, InboxAdapter,
} from './types';

const THREADS = 'https://graph.threads.net/v1.0';
const MAX_REPLY = 500;
/** How many comments per page may be expanded into their nested replies. */
const MAX_NESTED_PARENTS = 10;
/** How many of our newest replies on other people's posts are watched. */
const MAX_OWN_REPLIES = 25;
/** Shown above a thread that hangs off our reply on someone else's post. */
export const OWN_REPLY_LABEL = 'Your reply: ';

const selfCache = new Map<string, { username: string | null; at: number }>();
const SELF_TTL_MS = 10 * 60 * 1000;

function threadsError(label: string, data: any, status: number): Error {
  const e = data?.error ?? {};
  const message = String(e.message ?? data?.message ?? `request failed (${status})`);
  if (status === 401 || Number(e.code) === 190) {
    return new Error(
      `${label}: Threads session expired, toggle cloud publishing off and on in Connect to refresh.`,
    );
  }
  return new Error(`${label}: ${message}`);
}

/** Our own username, so our replies can be told apart from visitors'. */
async function ownUsername(account: Account): Promise<string | null> {
  const cached = selfCache.get(account.externalId);
  if (cached && Date.now() - cached.at < SELF_TTL_MS) return cached.username;
  const fallback = (account.displayId ?? '').replace(/^@/, '').trim().toLowerCase() || null;
  const r = await httpJson({
    provider: 'threads',
    url: withParams(`${THREADS}/me`, { fields: 'id,username' }),
    headers: { Authorization: `Bearer ${account.token}` },
  });
  const seen = r.status === 200 || r.status === 201 ? String(r.data?.username ?? '') : '';
  const username = seen ? seen.toLowerCase() : fallback;
  selfCache.set(account.externalId, { username, at: Date.now() });
  return username;
}

/**
 * Our replies on other people's posts that got answers. Each one is swept
 * like a post of our own (its `/replies` are the answers to us), so people
 * answering a comment we left elsewhere land in Community too. Replies under
 * our own posts are skipped: the post's own sweep already reads them.
 * Best-effort: a failed read only means this sweep sees our posts alone.
 */
async function ownRepliesElsewhere(account: Account, ownPostIds: Set<string>) {
  try {
    const r = await httpJson({
      url: withParams(`${THREADS}/${account.externalId}/replies`, {
        fields: 'id,text,permalink,timestamp,has_replies,root_post',
        limit: MAX_OWN_REPLIES,
      }),
      provider: 'threads',
      headers: { Authorization: `Bearer ${account.token}` },
    });
    if (r.status !== 200 && r.status !== 201) return [];
    return (Array.isArray(r.data?.data) ? r.data.data : [])
      .filter((p: any) => p?.has_replies && !ownPostIds.has(String(p?.root_post?.id ?? '')))
      .map((p: any) => ({
        externalId: String(p.id),
        commentCount: 1,
        url: p?.permalink ?? null,
        text: previewText(`${OWN_REPLY_LABEL}${typeof p?.text === 'string' ? p.text : ''}`),
        thumbnail: null,
        postedAt: isoDate(p?.timestamp),
        mediaKind: 'text',
      }));
  } catch {
    return [];
  }
}

function noMessaging(): never {
  throw new Error('Threads has no messaging API — comments only.');
}

export const threads: InboxAdapter = {
  capabilities(): Capabilities {
    return { inbox: false, comments: true, hideComment: false, deleteComment: false };
  },

  async listConversations(): Promise<Page<NormalizedConversation>> {
    noMessaging();
  },

  async listMessages(): Promise<Page<NormalizedMessage>> {
    noMessaging();
  },

  async sendMessage(): Promise<SendResult> {
    noMessaging();
  },

  async listComments(account, postId, cursor): Promise<Page<NormalizedComment>> {
    const fields = 'id,text,timestamp,username,name,profile_picture_url,replied_to,has_replies';
    const url = withParams(`${THREADS}/${postId}/replies`, {
      fields,
      limit: 100,
      after: cursor ?? undefined,
    });
    const r = await httpJson({ url, provider: 'threads', headers: { Authorization: `Bearer ${account.token}` } });
    if (r.status !== 200 && r.status !== 201) throw threadsError('Threads replies', r.data, r.status);
    const me = await ownUsername(account);

    const toComment = (c: any): NormalizedComment => {
      const repliedTo = c?.replied_to?.id ? String(c.replied_to.id) : '';
      return {
        externalId: String(c.id),
        // A reply aimed at the post itself is a root in the inbox; only a
        // reply aimed at another comment nests under it.
        parentExternalId: repliedTo && repliedTo !== postId ? repliedTo : null,
        authorName: c?.username
          ? `@${String(c.username).replace(/^@/, '')}`
          : c?.name
            ? String(c.name)
            : 'Threads user',
        authorAvatar: c?.profile_picture_url ?? null,
        body: typeof c?.text === 'string' ? c.text : '',
        createdAt: isoTime(c?.timestamp ?? new Date().toISOString()),
        isOwn: !!me && String(c?.username ?? '').toLowerCase() === me,
      };
    };

    const top = Array.isArray(r.data?.data) ? r.data.data : [];
    const items: NormalizedComment[] = top.map(toComment);

    // Replies to replies live one level deeper and never appear in the
    // post's own reply list, so walk down for the comments that have
    // children (bounded: the Threads API allows 5 calls/s per account).
    const parents = top.filter((c: any) => c?.has_replies).slice(0, MAX_NESTED_PARENTS);
    for (const parent of parents) {
      try {
        const nested = await httpJson({
          url: withParams(`${THREADS}/${parent.id}/replies`, { fields, limit: 50 }),
          provider: 'threads',
          headers: { Authorization: `Bearer ${account.token}` },
        });
        if (nested.status !== 200 && nested.status !== 201) continue;
        for (const c of Array.isArray(nested.data?.data) ? nested.data.data : []) {
          items.push(toComment(c));
        }
      } catch {
        // One unreadable branch must not hide the rest of the thread.
      }
    }

    return { items, cursor: r.data?.paging?.cursors?.after ?? null };
  },

  /** Newest own threads, including ones published outside Sosial. The API
   *  only exposes a boolean (`has_replies`), which is all the sweep needs:
   *  posts without replies are skipped. The caption and permalink come along
   *  in the same read so the inbox can show what was commented on. */
  async listOwnPosts(account, limit) {
    const url = withParams(`${THREADS}/${account.externalId}/threads`, {
      fields: 'id,has_replies,text,permalink,timestamp,media_type,media_url,thumbnail_url',
      limit: Math.max(1, Math.min(limit, 50)),
    });
    const r = await httpJson({ url, provider: 'threads', headers: { Authorization: `Bearer ${account.token}` } });
    if (r.status !== 200 && r.status !== 201) throw threadsError('Threads posts', r.data, r.status);
    const posts = (r.data?.data ?? []).map((p: any) => ({
      externalId: String(p.id),
      commentCount: p?.has_replies ? 1 : 0,
      url: p?.permalink ?? null,
      text: previewText(p?.text),
      // Videos expose a poster frame; images expose the file itself.
      thumbnail: p?.thumbnail_url ?? p?.media_url ?? null,
      postedAt: isoDate(p?.timestamp),
      mediaKind: mediaKind(p?.media_type),
    }));
    return posts.concat(await ownRepliesElsewhere(account, new Set(posts.map((p: any) => p.externalId))));
  },

  async replyToComment(account, commentId, content): Promise<SendResult> {
    const text = content.text.trim();
    if (!text) throw new Error('Threads reply is empty.');
    if (text.length > MAX_REPLY) {
      throw new Error(`Threads replies are limited to ${MAX_REPLY} characters.`);
    }
    // Replies are containers with reply_to_id, then published — same flow as
    // a normal post, so the publish adapter's retry/status handling is reused.
    // fast: text-only, so publish immediately instead of paying the media
    // status-poll cycle.
    const externalId = await publishOne({
      threadsId: account.externalId,
      token: account.token,
      text,
      kind: 'TEXT',
      replyToId: commentId,
      fast: true,
    });
    return { externalId, sentAt: new Date().toISOString() };
  },
};

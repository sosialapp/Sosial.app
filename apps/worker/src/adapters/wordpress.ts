/**
 * WordPress adapter: comments only (WordPress has no direct messages).
 * Official REST endpoints (https://developer.wordpress.org/rest-api/reference/comments/):
 *   Read:   GET  /wp-json/wp/v2/comments?post=<id>
 *   Reply:  POST /wp-json/wp/v2/comments { post, parent, content }
 *   Posts:  GET  /wp-json/wp/v2/posts?include=<ids>
 *   Me:     GET  /wp-json/wp/v2/users/me
 * Auth is the Application Password the channel was connected with (Basic),
 * the same credential the publisher uses (../wordpress.ts).
 *
 * Comment ids are per site, so every id Sosial stores carries the site host
 * and the post: "<host>/<post id>/<comment id>". Two blogs can both have a
 * comment 12 and must not collide in the shared comments table.
 */
import { siteBase } from '../wordpress';
import { httpJson, MissingScope, withParams } from './http';
import { isoDate, plainText, previewText } from './postPreview';
import type {
  Account, Page, NormalizedConversation, NormalizedMessage, NormalizedComment,
  SendResult, Capabilities, InboxAdapter, OwnPost,
} from './types';

const PAGE = 100;

function host(base: string): string {
  return base.replace(/^https?:\/\//i, '').toLowerCase();
}

export function wpCommentId(siteHost: string, postId: string | number, commentId: string | number): string {
  return `${siteHost}/${postId}/${commentId}`;
}

/** "<host>/<post>/<comment>" back into its parts (host may contain a path). */
export function parseWpCommentId(id: string): { postId: string; commentId: string } {
  const m = /\/(\d+)\/(\d+)$/.exec(String(id));
  if (!m) throw new Error('That WordPress comment id is not one Sosial stored, refresh the comments.');
  return { postId: m[1], commentId: m[2] };
}

function auth(account: Account): Record<string, string> {
  const user = String(account.metadata?.username ?? account.displayId ?? '').trim();
  if (!user) throw new Error('WordPress username is missing, reconnect the channel in Connect.');
  return { Authorization: `Basic ${Buffer.from(`${user}:${account.token}`).toString('base64')}` };
}

function wpError(label: string, data: any, status: number): Error {
  const msg = typeof data?.message === 'string' && data.message
    ? plainText(data.message) ?? data.message
    : `request failed (${status})`;
  if (status === 401) {
    return new MissingScope(`${label}: WordPress did not accept the application password. Create a new one and reconnect the channel.`);
  }
  if (status === 403) {
    return new MissingScope(`${label}: this WordPress user cannot manage comments (${msg}). Connect a user with the Editor or Administrator role.`);
  }
  if (status === 404 && /rest_no_route/i.test(String(data?.code ?? ''))) {
    return new Error(`${label}: the WordPress REST API is turned off on this site.`);
  }
  return new Error(`${label}: ${msg}`);
}

/** One REST comment into the shared shape. */
export function toWpComment(raw: any, siteHost: string, account: Account): NormalizedComment {
  const postId = String(raw?.post ?? '');
  const parent = Number(raw?.parent ?? 0);
  const avatars = raw?.author_avatar_urls ?? {};
  const avatar = avatars['96'] ?? avatars['48'] ?? avatars['24'] ?? null;
  const myId = Number(account.metadata?.wpUserId ?? 0);
  const myName = String(account.metadata?.username ?? '').toLowerCase();
  const authorId = Number(raw?.author ?? 0);
  const isOwn =
    (myId > 0 && authorId === myId) ||
    (myId === 0 && authorId > 0 && !!myName && String(raw?.author_name ?? '').toLowerCase() === myName);
  return {
    externalId: wpCommentId(siteHost, postId, raw?.id ?? ''),
    parentExternalId: parent > 0 ? wpCommentId(siteHost, postId, parent) : null,
    authorName: String(raw?.author_name ?? '').trim() || 'WordPress reader',
    authorAvatar: typeof avatar === 'string' ? avatar : null,
    body: plainText(raw?.content?.rendered ?? '') ?? '',
    createdAt: isoDate(raw?.date_gmt ? `${String(raw.date_gmt).replace(/Z$/, '')}Z` : raw?.date) ?? new Date().toISOString(),
    isOwn,
  };
}

function noMessaging(): never {
  throw new Error('WordPress has no direct messages, comments only.');
}

export const wordpress: InboxAdapter = {
  capabilities(): Capabilities {
    return { inbox: false, comments: true, hideComment: false, deleteComment: false };
  },

  async listConversations(): Promise<Page<NormalizedConversation>> { noMessaging(); },
  async listMessages(): Promise<Page<NormalizedMessage>> { noMessaging(); },
  async sendMessage(): Promise<SendResult> { noMessaging(); },

  /** Learns the connected user's id once, so our own replies are marked. */
  async prepare(account) {
    if (Number(account.metadata?.wpUserId ?? 0) > 0) return null;
    const base = siteBase(account.instanceUrl);
    const r = await httpJson({
      provider: 'wordpress',
      url: withParams(`${base}/wp-json/wp/v2/users/me`, { _fields: 'id,name' }),
      headers: auth(account),
    });
    if (r.status !== 200) throw wpError('WordPress account', r.data, r.status);
    const id = Number(r.data?.id ?? 0);
    return id > 0 ? { wpUserId: id } : null;
  },

  async listComments(account, postId, cursor): Promise<Page<NormalizedComment>> {
    const base = siteBase(account.instanceUrl);
    const page = Math.max(1, Number(cursor ?? 1) || 1);
    const r = await httpJson({
      provider: 'wordpress',
      url: withParams(`${base}/wp-json/wp/v2/comments`, {
        post: postId,
        per_page: PAGE,
        page,
        orderby: 'date_gmt',
        order: 'asc',
        _fields: 'id,post,parent,author,author_name,author_avatar_urls,content,date,date_gmt',
      }),
      headers: auth(account),
    });
    // Past the last page WordPress answers 400 rest_post_invalid_page_number.
    if (r.status === 400 && page > 1) return { items: [], cursor: null };
    if (r.status !== 200) throw wpError('WordPress comments', r.data, r.status);
    const rows = Array.isArray(r.data) ? r.data : [];
    const siteHost = host(base);
    return {
      items: rows.map((c: any) => toWpComment(c, siteHost, account)),
      cursor: rows.length >= PAGE ? String(page + 1) : null,
    };
  },

  /** Posts with recent comments: the newest 100 comments on the site say
   *  which posts are live, then one read fetches those posts' details. */
  async listOwnPosts(account, limit): Promise<OwnPost[]> {
    const base = siteBase(account.instanceUrl);
    const recent = await httpJson({
      provider: 'wordpress',
      url: withParams(`${base}/wp-json/wp/v2/comments`, {
        per_page: PAGE, orderby: 'date_gmt', order: 'desc', _fields: 'post',
      }),
      headers: auth(account),
    });
    if (recent.status !== 200) throw wpError('WordPress comments', recent.data, recent.status);
    const counts = new Map<string, number>();
    for (const c of Array.isArray(recent.data) ? recent.data : []) {
      const id = String(c?.post ?? '');
      if (id && id !== '0') counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    const ids = [...counts.keys()].slice(0, Math.max(1, limit));
    if (!ids.length) return [];
    const posts = await httpJson({
      provider: 'wordpress',
      url: withParams(`${base}/wp-json/wp/v2/posts`, {
        include: ids.join(','), per_page: ids.length, _fields: 'id,link,title,excerpt,date_gmt',
      }),
      headers: auth(account),
    });
    const byId = new Map<string, any>();
    if (posts.status === 200) {
      for (const p of Array.isArray(posts.data) ? posts.data : []) byId.set(String(p?.id ?? ''), p);
    }
    return ids.map((id) => {
      const p = byId.get(id);
      return {
        externalId: id,
        commentCount: counts.get(id) ?? 0,
        url: p?.link ?? null,
        text: previewText(plainText(p?.title?.rendered) ?? plainText(p?.excerpt?.rendered)),
        thumbnail: null,
        postedAt: isoDate(p?.date_gmt ? `${String(p.date_gmt).replace(/Z$/, '')}Z` : null),
        mediaKind: 'text',
      };
    });
  },

  async replyToComment(account, commentId, content): Promise<SendResult> {
    const text = content.text.trim();
    if (!text) throw new Error('WordPress reply is empty.');
    const base = siteBase(account.instanceUrl);
    const { postId, commentId: parent } = parseWpCommentId(commentId);
    const r = await httpJson({
      provider: 'wordpress',
      method: 'POST',
      url: `${base}/wp-json/wp/v2/comments`,
      headers: auth(account),
      body: { post: Number(postId), parent: Number(parent), content: text },
    });
    if (r.status !== 200 && r.status !== 201) throw wpError('WordPress reply', r.data, r.status);
    const id = r.data?.id;
    if (!id) throw new Error('WordPress accepted the reply but returned no id, refresh the comments.');
    return {
      externalId: wpCommentId(host(base), postId, id),
      sentAt: isoDate(r.data?.date_gmt ? `${String(r.data.date_gmt).replace(/Z$/, '')}Z` : null) ?? new Date().toISOString(),
    };
  },
};

/**
 * X adapter: publishing and analytics only.
 *
 * Sosial posts to X and reads the numbers on the account's own tweets
 * (likes, replies count, reposts, views), nothing else. It does NOT read or
 * send direct messages, does NOT read replies or mentions and does NOT reply
 * to anyone: the capabilities below say so, the sync and auto-reply code
 * skip X, and the OAuth scopes no longer ask for dm.read / dm.write.
 * Scopes: tweet.read tweet.write users.read offline.access media.write
 */
import { httpJson, httpError, withParams } from './http';
import { isoDate, mediaKind, previewText } from './postPreview';
import type { Capabilities, InboxAdapter, OwnPost } from './types';

const X = 'https://api.x.com/2';
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

const NOT_SUPPORTED = 'X is publishing and analytics only in Sosial: no comments, replies or messages.';
const refuse = (): Promise<never> => Promise.reject(new Error(NOT_SUPPORTED));

export const x: InboxAdapter = {
  capabilities(): Capabilities {
    return { inbox: false, comments: false, hideComment: false, deleteComment: false };
  },

  // Inbox surface: refused, never called (X is not in any sync provider list).
  listConversations: refuse,
  listMessages: refuse,
  sendMessage: refuse,
  listComments: refuse,
  replyToComment: refuse,

  /** Your own recent tweets with their public numbers, for analytics on
   *  posts made outside Sosial. Text + first media preview come from the
   *  same read; the reply count is a number, the replies themselves are
   *  never read. */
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
};

/**
 * Google Business Profile adapter: reviews, read and reply.
 *   Reviews: GET https://mybusiness.googleapis.com/v4/{location}/reviews
 *   Reply:   PUT https://mybusiness.googleapis.com/v4/{review}/reply { comment }
 *   Docs:    https://developers.google.com/my-business/reference/rest/v4/accounts.locations.reviews
 * Scope business.manage, the same one publishing uses. Token refresh is the
 * publisher's (../gmb.ts ensureToken), called by sync.ts.
 *
 * A location is one "post" in the inbox (shown as "Google reviews"): each
 * review is a top-level comment with its stars in `rating`, and the owner's
 * answer is our own reply under it ("<review name>/reply"). Google keeps one
 * answer per review, so replying again replaces it.
 */
import { httpJson, MissingScope, withParams } from './http';
import { isoDate } from './postPreview';
import type {
  Account, Page, NormalizedConversation, NormalizedMessage, NormalizedComment,
  SendResult, Capabilities, InboxAdapter, OwnPost,
} from './types';

const V4 = 'https://mybusiness.googleapis.com/v4';
const LOCATION = /^accounts\/[^/]+\/locations\/[^/]+$/;
const REVIEW = /^accounts\/[^/]+\/locations\/[^/]+\/reviews\/[^/]+$/;
const MAX_REPLY = 4096;

const STARS: Record<string, number> = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5 };

export function starRating(value: unknown): number | null {
  if (typeof value === 'number' && value >= 1 && value <= 5) return Math.round(value);
  return STARS[String(value ?? '').toUpperCase()] ?? null;
}

function gError(label: string, data: any, status: number): Error {
  const e = data?.error ?? {};
  const msg = String(e?.message ?? data?.message ?? `request failed (${status})`);
  if (status === 401) {
    return new Error(`${label}: Google session expired, reconnect Google Business Profile in Connect.`);
  }
  if (status === 403) {
    if (/has not been used|is disabled|accessNotConfigured/i.test(msg)) {
      return new MissingScope(`${label}: the Google Cloud project needs the Business Profile API (My Business v4) turned on and allow-listed before reviews can sync.`);
    }
    return new MissingScope(`${label}: this Google account cannot manage reviews for the location. Reconnect with an owner or manager of the Business Profile.`);
  }
  return new Error(`${label}: ${msg}`);
}

/** One review (and the owner's answer, when there is one) into comment rows. */
export function reviewRows(raw: any, account: Account): NormalizedComment[] {
  const name = String(raw?.name ?? '');
  if (!name) return [];
  const reviewer = raw?.reviewer ?? {};
  const rows: NormalizedComment[] = [{
    externalId: name,
    parentExternalId: null,
    authorName: reviewer?.isAnonymous ? 'Anonymous reviewer' : String(reviewer?.displayName ?? '').trim() || 'Google user',
    authorAvatar: reviewer?.profilePhotoUrl ?? null,
    body: String(raw?.comment ?? '').trim(),
    createdAt: isoDate(raw?.createTime) ?? new Date().toISOString(),
    isOwn: false,
    rating: starRating(raw?.starRating),
  }];
  const reply = raw?.reviewReply;
  if (reply && typeof reply.comment === 'string' && reply.comment.trim()) {
    rows.push({
      externalId: `${name}/reply`,
      parentExternalId: name,
      authorName: account.displayId ?? 'Owner',
      authorAvatar: null,
      body: reply.comment.trim(),
      createdAt: isoDate(reply.updateTime) ?? new Date().toISOString(),
      isOwn: true,
    });
  }
  return rows;
}

async function reviewsPage(account: Account, location: string, pageSize: number, pageToken?: string | null) {
  const r = await httpJson({
    provider: 'gmb',
    url: withParams(`${V4}/${location}/reviews`, { pageSize, pageToken: pageToken ?? undefined, orderBy: 'updateTime desc' }),
    headers: { Authorization: `Bearer ${account.token}` },
  });
  if (r.status !== 200) throw gError('Google reviews', r.data, r.status);
  return r.data ?? {};
}

function noMessaging(): never {
  throw new Error('Google Business Profile messaging is not offered through the API, reviews only.');
}

export const gmb: InboxAdapter = {
  capabilities(): Capabilities {
    return { inbox: false, comments: true, hideComment: false, deleteComment: false };
  },

  async listConversations(): Promise<Page<NormalizedConversation>> { noMessaging(); },
  async listMessages(): Promise<Page<NormalizedMessage>> { noMessaging(); },
  async sendMessage(): Promise<SendResult> { noMessaging(); },

  /** The location itself, with its review count as the change signal. */
  async listOwnPosts(account): Promise<OwnPost[]> {
    const location = String(account.externalId ?? '');
    if (!LOCATION.test(location)) return [];
    const data = await reviewsPage(account, location, 1);
    return [{
      externalId: location,
      commentCount: Math.max(0, Number(data?.totalReviewCount ?? 0)),
      url: null,
      text: null,
      thumbnail: null,
      postedAt: null,
      mediaKind: 'text',
    }];
  },

  async listComments(account, postId, cursor): Promise<Page<NormalizedComment>> {
    // Local posts published through Sosial carry no comments on Google.
    if (!LOCATION.test(postId)) return { items: [], cursor: null };
    const data = await reviewsPage(account, postId, 50, cursor);
    const items = (Array.isArray(data?.reviews) ? data.reviews : []).flatMap((rv: any) => reviewRows(rv, account));
    return { items, cursor: data?.nextPageToken ? String(data.nextPageToken) : null };
  },

  async replyToComment(account, commentId, content): Promise<SendResult> {
    const text = content.text.trim();
    if (!text) throw new Error('Review reply is empty.');
    if (text.length > MAX_REPLY) throw new Error(`Google review replies are limited to ${MAX_REPLY} characters.`);
    // Answering our own earlier answer edits it: Google keeps one per review.
    const review = String(commentId).replace(/\/reply$/, '');
    if (!REVIEW.test(review)) throw new Error('That is not a Google review Sosial stored, refresh the reviews.');
    const r = await httpJson({
      provider: 'gmb',
      method: 'PUT',
      url: `${V4}/${review}/reply`,
      headers: { Authorization: `Bearer ${account.token}` },
      body: { comment: text },
    });
    if (r.status !== 200) throw gError('Google review reply', r.data, r.status);
    return { externalId: `${review}/reply`, sentAt: isoDate(r.data?.updateTime) ?? new Date().toISOString() };
  },
};

/**
 * Posts view (p248): which channels can list their latest posts and delete
 * them on the network. Mirrors apps/worker/src/ownPosts.ts (READERS) and
 * apps/worker/src/remoteDelete.ts (DELETE_PROVIDERS, IN_APP_ONLY), and the
 * mobile copy in src/utils/channelPosts.ts. Change all three together.
 */

export const LIST_PROVIDERS = new Set([
  'facebook', 'instagram', 'threads', 'bluesky', 'mastodon', 'youtube', 'tiktok', 'tiktok_business', 'pinterest',
  'linkedin', 'gmb', 'vk', 'wordpress', 'ghost', 'devto', 'hashnode', 'discord', 'x', 'telegram',
]);

/** Listed from what Sosial sent there: the network can't give history. */
export const SENT_ONLY = new Set(['telegram']);

export const DELETE_PROVIDERS = new Set([
  'facebook', 'instagram', 'threads', 'x', 'youtube', 'bluesky', 'mastodon', 'linkedin', 'pinterest',
  'gmb', 'telegram', 'discord', 'vk', 'wordpress', 'ghost', 'devto', 'hashnode',
]);

/** What "delete" really does there, when it is not a plain delete. */
export const DELETE_KIND: Record<string, 'trash' | 'unpublish'> = {
  wordpress: 'trash',
  devto: 'unpublish',
};

/** Network keeps no app delete: the view links to the post instead. */
export const IN_APP_ONLY = new Set(['tiktok', 'tiktok_business']);

/** Posts on this account can only be deleted in the network's app: TikTok
 *  always, and Instagram accounts connected with an Instagram login (the
 *  worker sets metadata.deleteInApp from the token). */
export function deleteInApp(c: { provider: string; metadata?: Record<string, unknown> | null }): boolean {
  return IN_APP_ONLY.has(c.provider) || c.metadata?.deleteInApp === true;
}

export interface ChannelPostRow {
  id: string;
  channel_id: string;
  provider: string;
  external_id: string;
  post_target_id: string | null;
  url: string | null;
  body: string | null;
  thumbnail: string | null;
  media_kind: string | null;
  posted_at: string | null;
  likes: number;
  comments: number;
  shares: number;
  views: number | null;
  deleted_at: string | null;
  delete_requested_at: string | null;
  delete_error: string | null;
}

export const CHANNEL_POST_COLUMNS =
  'id, channel_id, provider, external_id, post_target_id, url, body, thumbnail, media_kind, posted_at, likes, comments, shares, views, deleted_at, delete_requested_at, delete_error';

export type DeleteState = 'idle' | 'pending' | 'failed';

export function deleteState(p: Pick<ChannelPostRow, 'delete_requested_at' | 'delete_error'>): DeleteState {
  if (p.delete_error) return 'failed';
  if (p.delete_requested_at) return 'pending';
  return 'idle';
}

/** A delete that sat queued this long without an answer is shown as stuck. */
export const DELETE_STUCK_MS = 5 * 60_000;

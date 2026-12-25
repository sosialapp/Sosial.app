import type { ConnectedChannel } from './types';

/**
 * TikTok's Business API refuses photo posts, so the worker publishes a
 * TikTok Business account's photos with the same account's original TikTok
 * connection (apps/worker/src/tiktokPhotoLogin.ts). This mirrors its match:
 * the explicit link, else the only connected original TikTok whose name is
 * the Business account's name or username.
 */
const normName = (v: unknown): string => (typeof v === 'string' ? v.trim().replace(/^@+/, '').trim().toLowerCase() : '');

/** The channel keeps its own regular TikTok login (connect flow, p310). */
export const hasOwnPhotoLogin = (biz: ConnectedChannel): boolean => biz.metadata?.ttPhotoLogin === true;

/** Starts the regular TikTok login for this channel's photo posts. */
export const photoLoginUrl = (biz: ConnectedChannel): string =>
  `/api/oauth/start?provider=tiktok&workspace_id=${encodeURIComponent(biz.workspace_id)}&photo_for=${encodeURIComponent(biz.id)}`;

export function photoLoginFor(biz: ConnectedChannel, channels: ConnectedChannel[]): ConnectedChannel | undefined {
  const originals = channels.filter((c) => c.provider === 'tiktok' && c.status === 'connected');
  const linked = typeof biz.metadata?.ttPhotoChannelId === 'string' ? biz.metadata.ttPhotoChannelId : '';
  if (linked) {
    const hit = originals.find((c) => c.id === linked);
    if (hit) return hit;
  }
  const m = biz.metadata ?? {};
  const names = new Set([m.displayName, m.nickname, m.username].map(normName).filter(Boolean));
  if (!names.size) return undefined;
  const hits = originals.filter((c) => {
    const n = normName(c.display_name ?? c.metadata?.displayName);
    return !!n && names.has(n);
  });
  return hits.length === 1 ? hits[0] : undefined;
}

/** Whether this TikTok (Business) channel can post photos now. */
export const canPostPhotos = (c: ConnectedChannel, all: ConnectedChannel[]): boolean =>
  c.provider !== 'tiktok_business' || hasOwnPhotoLogin(c) || !!photoLoginFor(c, all);

/** Why a photo post can't go to these TikTok channels yet (null = it can). */
export function photoLoginRefusal(missing: ConnectedChannel[]): string | null {
  if (!missing.length) return null;
  const who = missing.map((c) => '@' + String(c.handle || c.display_name || 'TikTok').replace(/^@+/, '')).join(', ');
  return `TikTok photo posts for ${who} need one more TikTok approval (TikTok only takes photos through its regular login). Approve it under Channels in Sosial, or reconnect TikTok, then try again. Videos post without it.`;
}

/** TikTok Business accounts among the picks that can't post this photo post yet. */
export function missingPhotoLogin(picked: ConnectedChannel[], all: ConnectedChannel[], isPhoto: boolean): ConnectedChannel[] {
  if (!isPhoto) return [];
  return picked.filter((c) => c.provider === 'tiktok_business' && !hasOwnPhotoLogin(c) && !photoLoginFor(c, all));
}

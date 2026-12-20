/**
 * TikTok Business photo posts go out through the original TikTok login.
 *
 * TikTok's Business API refuses every photo publish with 40002 ("The request
 * parameter type is incorrect"), for personal and Business accounts alike
 * (tested 2026-12-20). Photos work through the original Content Posting API,
 * so a Business account's photo post is published with the original TikTok
 * connection of the same account in the same team. Videos, comments and
 * insights stay on Business.
 *
 * The two logins are different TikTok apps, so their account ids differ; the
 * account is matched by an explicit link (metadata.ttPhotoChannelId on the
 * Business channel) or else by name.
 */

export interface PhotoCandidate {
  id: string;
  display_name: string | null;
  metadata: any;
}

/** "@Sosial " → "sosial": names compared without the @, case or spaces around. */
export function normName(s: unknown): string {
  return String(s ?? '').trim().replace(/^@+/, '').trim().toLowerCase();
}

/**
 * The original TikTok connection that posts this Business account's photos:
 * the linked one when it is still connected, else the only one whose name is
 * the Business account's display name or username. Two that match = unsure,
 * none is picked (posting as the wrong account is worse than asking).
 */
export function pickPhotoChannel(businessMeta: any, originals: PhotoCandidate[]): PhotoCandidate | null {
  const linked = String(businessMeta?.ttPhotoChannelId ?? '').trim();
  if (linked) {
    const hit = originals.find((c) => c.id === linked);
    if (hit) return hit;
  }
  const names = new Set(
    [businessMeta?.displayName, businessMeta?.nickname, businessMeta?.username].map(normName).filter(Boolean),
  );
  if (!names.size) return null;
  const hits = originals.filter((c) => {
    const n = normName(c.display_name ?? c.metadata?.displayName);
    return !!n && names.has(n);
  });
  return hits.length === 1 ? hits[0] : null;
}

/** Shown on the post when no original login can post this account's photos. */
export function needsPhotoLogin(handle: string): string {
  const who = handle ? `@${handle.replace(/^@+/, '')}` : 'this account';
  return `TikTok photo posts need a one-time TikTok login for ${who}: in Channels, connect TikTok with the same account (videos, comments and DMs stay on TikTok Business), then retry.`;
}

/* ------------- the login kept with the channel (tiktok_photo_logins) ------------- */

interface PhotoLoginRow {
  access_token_secret_id: string | null;
  refresh_token_secret_id: string | null;
  expires_at: string | null;
}

const inflight = new Map<string, Promise<string | null>>();

/**
 * Access token of the regular TikTok login kept with a TikTok (Business)
 * channel, refreshed 10 minutes before it expires; null when the channel has
 * none. One refresh at a time per channel (TikTok rotates the refresh token).
 */
export function photoLoginToken(channelId: string): Promise<string | null> {
  const running = inflight.get(channelId);
  if (running) return running;
  const p = loadPhotoLoginToken(channelId).finally(() => inflight.delete(channelId));
  inflight.set(channelId, p);
  return p;
}

async function loadPhotoLoginToken(channelId: string): Promise<string | null> {
  const { rest, readSecret, updateSecret } = await import('./db.js');
  const rows = await rest<PhotoLoginRow[]>(
    `/rest/v1/tiktok_photo_logins?channel_id=eq.${encodeURIComponent(channelId)}&select=access_token_secret_id,refresh_token_secret_id,expires_at`,
  ).catch(() => null);
  const row = rows?.[0];
  if (!row?.access_token_secret_id) return null;
  if (row.expires_at && Date.parse(row.expires_at) > Date.now() + 600_000) {
    const access = await readSecret(row.access_token_secret_id);
    if (access) return access;
  }
  const refresh = row.refresh_token_secret_id ? await readSecret(row.refresh_token_secret_id) : null;
  if (!refresh) throw new Error(sessionGone());
  const { clientCreds } = await import('./tiktok.js');
  const { key, secret } = await clientCreds({});
  const r = await fetch('https://open.tiktokapis.com/v2/oauth/token/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_key: key, client_secret: secret, grant_type: 'refresh_token', refresh_token: refresh }).toString(),
  });
  const j: any = await r.json().catch(() => ({}));
  if (!j?.access_token) {
    const msg = String(j?.error_description || j?.error || `HTTP ${r.status}`);
    if (/invalid_grant|invalid_request/i.test(msg)) throw new Error(sessionGone());
    throw new Error(`TikTok photo login refresh failed (${msg}), will retry.`);
  }
  await updateSecret(row.access_token_secret_id, String(j.access_token));
  if (row.refresh_token_secret_id && j.refresh_token) await updateSecret(row.refresh_token_secret_id, String(j.refresh_token));
  const rx = Number(j.refresh_expires_in);
  await rest(`/rest/v1/tiktok_photo_logins?channel_id=eq.${encodeURIComponent(channelId)}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({
      expires_at: new Date(Date.now() + Number(j.expires_in ?? 86400) * 1000).toISOString(),
      ...(rx > 0 ? { refresh_expires_at: new Date(Date.now() + rx * 1000).toISOString() } : {}),
      updated_at: new Date().toISOString(),
    }),
  }).catch(() => null);
  return String(j.access_token);
}

const sessionGone = () => 'The TikTok login used for photo posts expired: reconnect TikTok in Channels, then retry.';

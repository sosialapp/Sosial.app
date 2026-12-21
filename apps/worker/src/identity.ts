/**
 * Who each connected account really is, for the link page verified-owner
 * badge (p193). For every connected channel on a provider we can check, ask
 * the provider's own API, with the stored token, for the account's username
 * and record it in channel_identities (service role only).
 *
 * The point is that nobody can type this in: connected_channels.handle is
 * editable by workspace owners and the mobile import stores whatever handle
 * it is sent, but the username a provider returns for a working token belongs
 * to whoever owns that account.
 *
 * Runs after the avatar sync (same job). Best-effort: a failure keeps the last
 * check, which stops counting after 45 days (link_page_identities).
 */
import { required } from './env';
import { info, warn } from './logger';
import { accessToken, listChannels, tokenRow, type ChannelRow } from './avatars';

const IG_GRAPH = 'https://graph.instagram.com';
const FB_GRAPH = 'https://graph.facebook.com/v21.0';
const THREADS_API = 'https://graph.threads.net';
const X_API = 'https://api.x.com/2';
const YT_API = 'https://www.googleapis.com/youtube/v3';
const PIN_API = 'https://api.pinterest.com/v5';
const TT_API = 'https://open.tiktokapis.com/v2';

/** Providers whose username we can read back from their API. */
export const CHECKABLE = new Set(['instagram', 'threads', 'tiktok', 'x', 'youtube', 'pinterest', 'bluesky', 'facebook']);

/** A username as stored: lowercased, no leading @, only the characters handles use; '' when it isn't one. */
export function normalizeUsername(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const u = raw.trim().replace(/^@+/, '').toLowerCase();
  return /^[a-z0-9._-]{1,100}$/.test(u) ? u : '';
}

/** TikTok's username from a video's share link (https://www.tiktok.com/@name/video/123…). */
export function tiktokUsernameFromShareUrl(url: unknown): string {
  if (typeof url !== 'string') return '';
  try {
    const u = new URL(url);
    if (!/(^|\.)tiktok\.com$/.test(u.hostname)) return '';
    return normalizeUsername(u.pathname.match(/^\/@([^/]+)\//)?.[1] ?? '');
  } catch {
    return '';
  }
}

async function getJson(url: string, token: string, init: RequestInit = {}): Promise<any> {
  const r = await fetch(url, { ...init, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init.headers ?? {}) } });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error?.message ?? j?.message ?? `${r.status}`);
  return j;
}

/** The account's username as the provider reports it ('' when it has none we can read). */
export async function providerUsername(c: ChannelRow, token: string): Promise<string> {
  const ext = encodeURIComponent(c.external_id);
  switch (c.provider) {
    case 'instagram': {
      const j = await getJson(`${IG_GRAPH}/me?fields=id,username&access_token=${encodeURIComponent(token)}`, '');
      return normalizeUsername(j?.username);
    }
    case 'threads': {
      const j = await getJson(`${THREADS_API}/v1.0/me?fields=id,username`, token);
      return normalizeUsername(j?.username);
    }
    case 'x': {
      const j = await getJson(`${X_API}/users/${ext}`, token);
      return normalizeUsername(j?.data?.username);
    }
    case 'youtube': {
      // The channel's @handle ("customUrl"); older channels may have none.
      const j = await getJson(`${YT_API}/channels?part=snippet&mine=true`, token);
      return normalizeUsername(j?.items?.[0]?.snippet?.customUrl);
    }
    case 'pinterest': {
      const j = await getJson(`${PIN_API}/user_account`, token);
      return normalizeUsername(j?.username);
    }
    case 'facebook': {
      // A Page's vanity name (facebook.com/<username>); many Pages have none.
      const j = await getJson(`${FB_GRAPH}/${ext}?fields=username&access_token=${encodeURIComponent(token)}`, '');
      return normalizeUsername(j?.username);
    }
    case 'bluesky': {
      // The handle the account's DID resolves to, from its own server.
      const pds = (c.instance_url || 'https://bsky.social').replace(/\/+$/, '');
      const j = await getJson(`${pds}/xrpc/app.bsky.actor.getProfile?actor=${ext}`, '');
      return normalizeUsername(j?.handle);
    }
    case 'tiktok': {
      // The app has no profile scope, but every video's share link carries the
      // @username; an account with no videos can't be checked yet.
      const j = await getJson(`${TT_API}/video/list/?fields=share_url`, token, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ max_count: 1 }),
      });
      return tiktokUsernameFromShareUrl(j?.data?.videos?.[0]?.share_url);
    }
    default:
      return '';
  }
}

async function saveIdentity(c: ChannelRow, username: string): Promise<void> {
  const base = required('WORKER_SUPABASE_URL').replace(/\/+$/, '');
  const key = required('WORKER_SERVICE_ROLE_KEY');
  const r = await fetch(`${base}/rest/v1/channel_identities?on_conflict=channel_id`, {
    method: 'POST',
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates,return=minimal',
    },
    body: JSON.stringify({ channel_id: c.id, workspace_id: c.workspace_id, provider: c.provider, username, checked_at: new Date().toISOString() }),
  });
  if (!r.ok) throw new Error(`save identity (${r.status}): ${(await r.text().catch(() => '')).slice(0, 200)}`);
}

/** Check every connected, checkable account (one workspace, or all). */
export async function verifyIdentities(workspaceId?: string, channelId?: string): Promise<{ checked: number; saved: number; failed: string[] }> {
  const all = await listChannels(channelId);
  const rows = all.filter((c) => CHECKABLE.has(c.provider) && (!workspaceId || c.workspace_id === workspaceId));
  const failed: string[] = [];
  let saved = 0;
  for (const c of rows) {
    try {
      const token = await accessToken(c, tokenRow(c));
      const username = await providerUsername(c, token);
      if (!username) continue;
      await saveIdentity(c, username);
      saved++;
    } catch (e: any) {
      failed.push(c.provider);
      warn(`identity ${c.provider}/${c.external_id}: ${String(e?.message ?? e)}`);
    }
  }
  info(`verify_identities: ${rows.length} checked, ${saved} saved${failed.length ? `, failed ${failed.join(',')}` : ''}`);
  return { checked: rows.length, saved, failed };
}

/**
 * Server-side avatar backfill. Every cloud channel's tokens live in Vault, so
 * the worker can fetch each provider's profile picture itself and write it to
 * connected_channels.metadata.avatar, the field the web app renders. This is
 * what lets avatars appear without the user ever opening the mobile app.
 *
 * Failure policy: best-effort. A dead/expired token logs a warning and leaves
 * the channel status untouched (publishing owns that lifecycle).
 */
import { readSecret } from './db';
import { publicUpload, restPatch } from './rest';
import { required } from './env';
import { info, warn } from './logger';
import { ensureToken as ensureTikTokToken } from './tiktok';
import { businessScopesOf, ensureToken as ensureTikTokBusinessToken, getBusinessProfile } from './tiktokBusiness';
import { ensureToken as ensureXToken } from './x';
import { ensureToken as ensureLinkedInToken } from './linkedin';
import { ensureToken as ensurePinterestToken } from './pinterest';
import { ensureToken as ensureYouTubeToken } from './youtube';
import { ensureToken as ensureGmbToken } from './gmb';
import { ensureSession as ensureBlueskySession } from './bsky';

const FB_GRAPH = 'https://graph.facebook.com/v27.0';
const IG_GRAPH = 'https://graph.instagram.com';
const THREADS_API = 'https://graph.threads.net';
const X_API = 'https://api.x.com/2';
const YT_API = 'https://www.googleapis.com/youtube/v3';
const PIN_API = 'https://api.pinterest.com/v5';
const LI_API = 'https://api.linkedin.com';
const TT_API = 'https://open.tiktokapis.com/v2';

export interface TokenRow {
  access_token_secret_id: string | null;
  refresh_token_secret_id: string | null;
  expires_at: string | null;
}

export interface ChannelRow {
  id: string;
  workspace_id: string;
  provider: string;
  external_id: string;
  instance_url: string | null;
  metadata: Record<string, any> | null;
  oauth_app_id?: string | null;
  status?: string;
  /** Background reads wait until then (usage.ts). */
  api_backoff_until?: string | null;
  channel_tokens: TokenRow | TokenRow[] | null;
}

function base(): string {
  return required('WORKER_SUPABASE_URL').replace(/\/+$/, '');
}

function key(): string {
  return required('WORKER_SERVICE_ROLE_KEY');
}

function errText(j: any, fallback: string): string {
  const m = j?.error?.message ?? j?.message ?? j?.error_description ?? j?.error;
  if (typeof m === 'string' && m) return m;
  if (m && typeof m === 'object') return fallback;
  return fallback;
}

export function tokenRow(c: ChannelRow): TokenRow {
  const t = Array.isArray(c.channel_tokens) ? c.channel_tokens[0] : c.channel_tokens;
  return t ?? { access_token_secret_id: null, refresh_token_secret_id: null, expires_at: null };
}

/**
 * A Bundle-shaped object is enough for the provider refresh helpers: they read
 * only secrets + channel.id/external_id/instance_url/metadata.
 */
export function bundleFor(c: ChannelRow, t: TokenRow): any {
  return {
    target: { id: '', provider: c.provider, caption: null, options: {}, status: 'avatars' },
    post: { id: '', title: '', body: '' },
    media: [],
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
  };
}

async function directToken(c: ChannelRow, t: TokenRow): Promise<string> {
  if (!t.access_token_secret_id) {
    throw new Error(`${c.provider} token missing, reconnect the channel.`);
  }
  const v = await readSecret(t.access_token_secret_id);
  if (!v) throw new Error(`${c.provider} token unavailable, reconnect the channel.`);
  return v;
}

/** Fresh access token for a channel, refreshing via the provider helper. */
export async function accessToken(c: ChannelRow, t: TokenRow): Promise<string> {
  const b = bundleFor(c, t);
  switch (c.provider) {
    case 'tiktok':
      return ensureTikTokToken(b);
    case 'tiktok_business':
      return ensureTikTokBusinessToken(b);
    case 'x':
      return ensureXToken(b);
    case 'linkedin':
      return ensureLinkedInToken(b);
    case 'pinterest':
      return ensurePinterestToken(b);
    case 'youtube':
      return ensureYouTubeToken(b);
    case 'gmb':
      return ensureGmbToken(b);
    case 'bluesky':
      return (await ensureBlueskySession(b)).token;
    default:
      return directToken(c, t);
  }
}

async function getJson(url: string, token: string): Promise<any> {
  const r = await fetch(url, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(errText(j, `${r.status}`));
  return j;
}

function firstString(...vals: any[]): string {
  for (const v of vals) {
    if (typeof v === 'string' && v) return v;
  }
  return '';
}

/** Resolve the provider profile picture URL for one channel. */
async function avatarUrl(c: ChannelRow, token: string): Promise<string> {
  const ext = c.external_id;
  switch (c.provider) {
    case 'facebook': {
      const r = await fetch(
        `${FB_GRAPH}/${encodeURIComponent(ext)}/picture?redirect=false&type=normal&width=320&access_token=${encodeURIComponent(token)}`,
      );
      const j: any = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(errText(j, `${r.status}`));
      return firstString(j?.data?.url);
    }
    case 'instagram': {
      const j = await getJson(`${IG_GRAPH}/me?fields=id,username,profile_picture_url&access_token=${encodeURIComponent(token)}`, '');
      return firstString(j?.profile_picture_url);
    }
    case 'threads': {
      const j = await getJson(`${THREADS_API}/v1.0/me?fields=id,username,threads_profile_picture_url`, token);
      return firstString(j?.threads_profile_picture_url);
    }
    case 'tiktok': {
      const j = await getJson(`${TT_API}/user/info/?fields=open_id,avatar_url`, token);
      return firstString(j?.data?.user?.avatar_url);
    }
    case 'tiktok_business': {
      const prof = await getBusinessProfile(token, ext, businessScopesOf(c.metadata));
      return firstString(prof?.profile_image);
    }
    case 'discord': {
      // Guild icon is public CDN, no token needed in the URL itself.
      // Servers without an icon honestly return nothing (brand disc stays).
      const guildId = c.metadata?.guildId;
      if (typeof guildId !== 'string' || !guildId) return '';
      const res = await fetch('https://discord.com/api/v10/users/@me/guilds', {
        headers: { Authorization: `Bot ${token}` },
      });
      const guilds = (await res.json().catch(() => [])) as { id: string; icon: string | null }[];
      if (!res.ok || !Array.isArray(guilds)) {
        throw new Error(`discord guilds (${res.status})`);
      }
      const icon = guilds.find((g) => g?.id === guildId)?.icon;
      if (!icon) return '';
      const ext = icon.startsWith('a_') ? 'gif' : 'png';
      return `https://cdn.discordapp.com/icons/${guildId}/${icon}.${ext}`;
    }
    case 'x': {
      const j = await getJson(`${X_API}/users/${encodeURIComponent(ext)}?user.fields=profile_image_url`, token);
      return firstString(j?.data?.profile_image_url).replace(/_normal(\.\w+)$/, '$1');
    }
    case 'youtube': {
      const j = await getJson(`${YT_API}/channels?part=snippet&mine=true`, token);
      const th = j?.items?.[0]?.snippet?.thumbnails ?? {};
      return firstString(th.high?.url, th.medium?.url, th.default?.url);
    }
    case 'pinterest': {
      const j = await getJson(`${PIN_API}/user_account`, token);
      // v5 returns profile_image as a URL string (older shape: size-keyed object).
      const img = j?.profile_image;
      if (typeof img === 'string') return firstString(img);
      return firstString(img?.medium_https, img?.small_https, img?.large_https);
    }
    case 'linkedin': {
      // Posting as a Company Page: the Page logo was saved when it was picked.
      const orgLogo = (c.metadata as Record<string, unknown> | null)?.liOrgLogo;
      if (typeof orgLogo === 'string' && orgLogo) return orgLogo;
      // Community Management API apps have no OpenID (/v2/userinfo): the
      // member photo comes from r_basicprofile (/v2/me).
      const j = await getJson(
        `${LI_API}/v2/me?projection=(id,profilePicture(displayImage~:playableStreams))`,
        token,
      );
      const els = j?.profilePicture?.['displayImage~']?.elements ?? [];
      return firstString(els[els.length - 1]?.identifiers?.[0]?.identifier);
    }
    case 'bluesky': {
      const pds = (c.instance_url || 'https://bsky.social').replace(/\/+$/, '');
      const j = await getJson(
        `${pds}/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(ext)}`,
        '',
      );
      return firstString(j?.avatar);
    }
    case 'mastodon': {
      const inst = (c.instance_url || '').replace(/\/+$/, '');
      if (!inst) throw new Error('Mastodon channel missing instance URL.');
      const j = await getJson(`${inst}/api/v1/accounts/verify_credentials`, token);
      return firstString(j?.avatar, j?.avatar_static);
    }
    case 'gmb': {
      // Location cover photo via the v4 media library (first photo wins).
      // Photo-less locations honestly return nothing (brand disc stays).
      const parent = String(c.external_id ?? '');
      if (!/^accounts\/[^/]+\/locations\/[^/]+$/.test(parent)) {
        throw new Error('GBP location missing, reconnect the channel.');
      }
      const r = await fetch(
        `https://mybusiness.googleapis.com/v4/${parent}/media?pageSize=1`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      const j: any = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j?.error?.message ?? `gmb media (${r.status})`);
      const items = Array.isArray(j?.mediaItems) ? j.mediaItems : [];
      return firstString(items[0]?.googleUrl, items[0]?.thumbnailUrl);
    }
    case 'telegram': {
      // Chat photo lives behind two Bot API calls: getChat yields the file
      // id, getFile resolves it to a downloadable path. That link contains the
      // bot token and channel rows are readable by the whole workspace, so we
      // keep a copy and link to the copy. Chats without a photo honestly
      // return nothing (brand disc stays).
      const post = async (method: string, payload: Record<string, unknown>): Promise<any> => {
        const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const j: any = await r.json().catch(() => ({}));
        if (!r.ok || j?.ok !== true) {
          throw new Error(j?.description ?? `telegram ${method} (${r.status})`);
        }
        return j.result;
      };
      const chat = await post('getChat', { chat_id: ext });
      const fileId = chat?.photo?.small_file_id;
      if (typeof fileId !== 'string' || !fileId) return '';
      const file = await post('getFile', { file_id: fileId });
      if (typeof file?.file_path !== 'string' || !file.file_path) return '';
      const photo = await fetch(`https://api.telegram.org/file/bot${token}/${file.file_path}`, {
        signal: AbortSignal.timeout(15_000),
      }).catch(() => null); // its error text would contain the link
      if (!photo?.ok) throw new Error(`telegram photo download (${photo?.status ?? 'no answer'})`);
      const version = String(file.file_unique_id ?? file.file_path).replace(/[^A-Za-z0-9_-]/g, '');
      return publicUpload('channel-avatars', `${c.id}.jpg`, Buffer.from(await photo.arrayBuffer()), 'image/jpeg', version);
    }
    case 'wordpress': {
      // Site icon id lives on the REST index; the media item carries the
      // file URL (thumbnail when available, full size otherwise).
      const base = (c.instance_url || '').replace(/\/+$/, '');
      if (!/^https?:\/\//i.test(base)) throw new Error('WordPress channel missing site URL.');
      const username = c.metadata?.username;
      if (typeof username !== 'string' || !username) {
        throw new Error('WordPress channel missing username.');
      }
      const auth = `Basic ${Buffer.from(`${username}:${token}`).toString('base64')}`;
      const get = async (path: string): Promise<any> => {
        const r = await fetch(`${base}/wp-json${path}`, { headers: { Authorization: auth } });
        const j: any = await r.json().catch(() => ({}));
        if (!r.ok || !j) throw new Error(j?.message ?? `wordpress ${path} (${r.status})`);
        return j;
      };
      const root = await get('/');
      const iconId = Number(root?.site_icon ?? 0);
      if (!iconId) return '';
      const media = await get(`/wp/v2/media/${iconId}`);
      return firstString(
        media?.media_details?.sizes?.thumbnail?.source_url,
        media?.media_details?.sizes?.medium?.source_url,
        media?.source_url,
      );
    }
    case 'devto': {
      const r = await fetch('https://dev.to/api/users/me', { headers: { 'api-key': token } });
      const j: any = await r.json().catch(() => ({}));
      if (!r.ok || !j?.id) throw new Error(j?.error ?? `devto me (${r.status})`);
      return firstString(j?.profile_image_90, j?.profile_image);
    }
    default:
      throw new Error(`no avatar fetcher for provider '${c.provider}'`);
  }
}

export async function listChannels(channelId?: string): Promise<ChannelRow[]> {
  const url =
    `${base()}/rest/v1/connected_channels?status=in.(connected,inactive)` +
    `&select=id,workspace_id,provider,external_id,instance_url,metadata,oauth_app_id,channel_tokens(access_token_secret_id,refresh_token_secret_id,expires_at)` +
    (channelId ? `&id=eq.${encodeURIComponent(channelId)}` : '') +
    `&limit=1000`;
  const r = await fetch(url, {
    headers: { apikey: key(), Authorization: `Bearer ${key()}` },
  });
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    throw new Error(`list connected_channels (${r.status}): ${t.slice(0, 200)}`);
  }
  const j: any = await r.json().catch(() => []);
  return Array.isArray(j) ? (j as ChannelRow[]) : [];
}

/** Cheap liveness probe for a stored avatar URL. Hosts that refuse HEAD
 *  (405/501) are assumed alive, only clear rot triggers a refetch. */
async function urlAlive(url: string): Promise<boolean> {
  try {
    const r = await fetch(url, { method: 'HEAD', redirect: 'follow' });
    if (r.status === 405 || r.status === 501) return true;
    return r.ok;
  } catch {
    return false;
  }
}

/**
 * Fetch + persist avatars for every connected channel. Safe to call anytime:
 * live avatars are kept unless `force` is set; dead ones are refetched.
 * With a channel id only that account is looked at (right after connecting).
 */
export async function syncWorkspaceAvatars(
  workspaceId?: string,
  force = false,
  channelId?: string,
): Promise<{ checked: number; saved: number; failed: string[] }> {
  const all = await listChannels(channelId);
  const rows = workspaceId ? all.filter((c) => c.workspace_id === workspaceId) : all;
  const failed: string[] = [];
  let saved = 0;
  let checked = 0;

  for (const c of rows) {
    if (c.provider === 'whatsapp') continue;
    const existing = c.metadata?.avatar;
    if (existing && !force) {
      // Stored URLs rot (IG/TikTok sign theirs with expiries; Telegram file
      // paths die when the bot token rotates). A dead URL must be refetched,
      // not kept forever, probe it first.
      if (await urlAlive(existing)) continue;
    }
    checked++;
    const t = tokenRow(c);
    try {
      const token = await accessToken(c, t);
      const url = await avatarUrl(c, token);
      if (!url) throw new Error('provider returned no avatar');
      if (url === existing) continue;
      await restPatch('connected_channels', c.id, {
        metadata: { ...(c.metadata ?? {}), avatar: url },
        updated_at: new Date().toISOString(),
      });
      saved++;
    } catch (e: any) {
      failed.push(c.provider);
      warn(`avatar ${c.provider}/${c.external_id}: ${String(e?.message ?? e)}`);
    }
  }

  info(`sync_avatars: ${checked} missing, ${saved} saved${failed.length ? `, failed ${failed.join(',')}` : ''}`);
  return { checked, saved, failed };
}

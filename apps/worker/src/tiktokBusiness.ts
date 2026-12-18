/**
 * TikTok API for Business (Accounts API + Business Messaging API).
 *
 * Separate lane from the developer TikTok integration in tiktok.ts:
 * - API host business-api.tiktok.com/open_api/v1.3
 * - identity is creator_id from /tt_user/token_info/get/ (open_id at connect)
 * - every request uses the Access-Token header, not Authorization: Bearer
 * - every response is HTTP 200; envelope code 0 is the only success signal
 */
import { leasedRefresh } from './tokenLease';
import { readSecret, updateSecret } from './db';
import { env, required } from './env';
import { httpJson, MissingScope, RateLimited, withParams } from './adapters/http';
import { info } from './logger';

export const TT_BUSINESS_API = 'https://business-api.tiktok.com/open_api/v1.3';

interface Bundle {
  channel: {
    id: string;
    external_id: string;
    instance_url: string | null;
    metadata: any;
    oauth_app_id?: string | null;
  };
  secrets: {
    access_secret_id: string | null;
    refresh_secret_id: string | null;
    expires_at: string | null;
  };
}

export class BusinessApiError extends Error {
  constructor(readonly code: number, message: string) {
    super(message);
  }
}

export function parseBusinessText(text: string): any {
  // 19 digit snowflakes can exceed 2^53 and JSON.parse rounds them. Quote
  // numeric ids before parsing so comment/video/conversation ids stay exact.
  const safe = text.replace(/(\"(?:[a-z0-9_]*_id|id)\"\s*:\s*)(-?\d{10,})/g, '$1"$2"');
  return JSON.parse(safe);
}

export interface BusinessRequest {
  token: string;
  method?: string;
  path: string;
  query?: Record<string, string | number | boolean | undefined | null>;
  body?: unknown;
}

export async function businessRequest<T = any>(o: BusinessRequest): Promise<T> {
  const query = o.query
    ? Object.fromEntries(
        Object.entries(o.query).map(([k, v]) => [k, typeof v === 'boolean' ? String(v) : v]),
      )
    : undefined;
  const url = query
    ? withParams(`${TT_BUSINESS_API}${o.path}`, query)
    : `${TT_BUSINESS_API}${o.path}`;
  const r = await httpJson<any>({
    provider: 'tiktok_business',
    method: o.method ?? 'GET',
    url,
    headers: {
      'Access-Token': o.token,
      ...(o.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(o.body !== undefined ? { body: o.body } : {}),
    parse: parseBusinessText,
  });
  const j = r.data;
  if (!j || typeof j !== 'object') {
    throw new BusinessApiError(-1, `TikTok Business request failed (HTTP ${r.status}).`);
  }
  const code = Number(j.code ?? -1);
  if (code !== 0) {
    const msg = String(j.message ?? (j.raw ? `HTTP ${r.status}: ${j.raw}` : `TikTok Business error ${code}`));
    if (code === 40100) throw new RateLimited(60);
    if (code === 40130) throw new MissingScope(`TikTok Business: ${msg}`);
    throw new BusinessApiError(code, msg);
  }
  return (j.data ?? {}) as T;
}

function clientCreds(): { id: string; secret: string } {
  const id = env('TT_BUSINESS_CLIENT_ID') || env('TIKTOK_BUSINESS_CLIENT_ID');
  const secret = env('TT_BUSINESS_CLIENT_SECRET') || env('TIKTOK_BUSINESS_CLIENT_SECRET');
  if (!id || !secret) {
    throw new Error('TikTok Business needs TT_BUSINESS_CLIENT_ID + TT_BUSINESS_CLIENT_SECRET on the worker.');
  }
  return { id, secret };
}

async function patchExpiry(channelId: string, expiresAt: Date, refreshExpiresAt?: Date | null): Promise<void> {
  const base = required('WORKER_SUPABASE_URL').replace(/\/+$/, '');
  const k = required('WORKER_SERVICE_ROLE_KEY');
  const r = await fetch(`${base}/rest/v1/channel_tokens?channel_id=eq.${encodeURIComponent(channelId)}`, {
    method: 'PATCH',
    headers: {
      apikey: k,
      Authorization: `Bearer ${k}`,
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: JSON.stringify({
      expires_at: expiresAt.toISOString(),
      ...(refreshExpiresAt ? { refresh_expires_at: refreshExpiresAt.toISOString() } : {}),
      updated_at: new Date().toISOString(),
    }),
  });
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    throw new Error(`patch channel_tokens (${r.status}): ${t.slice(0, 200)}`);
  }
}

/** Valid access token, refreshing 10 minutes before expiry (Vault-backed). */
export async function ensureToken(b: Bundle, force = false): Promise<string> {
  const fresh =
    !force && b.secrets.expires_at && Date.parse(b.secrets.expires_at) > Date.now() + 600000;
  if (fresh && b.secrets.access_secret_id) {
    const access = await readSecret(b.secrets.access_secret_id);
    if (access) return access;
  }
  return leasedRefresh(b.channel.id, b.secrets, force, async (s) => {
    if (!s.refresh_token_secret_id) {
      throw new Error('TikTok Business session expired, reconnect TikTok Business.');
    }
    const refresh = await readSecret(s.refresh_token_secret_id);
    if (!refresh) throw new Error('TikTok Business session expired, reconnect TikTok Business.');
    const { id, secret } = clientCreds();
    const r = await fetch(`${TT_BUSINESS_API}/tt_user/oauth2/refresh_token/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: id,
        client_secret: secret,
        grant_type: 'refresh_token',
        refresh_token: refresh,
      }),
      signal: AbortSignal.timeout(15000),
    });
    const j: any = await r.json().catch(() => ({}));
    const d = j?.data ?? {};
    if (Number(j?.code) !== 0 || !d.access_token) {
      const msg = String(j?.message || `TikTok Business token refresh failed (HTTP ${r.status})`);
      if ([40104, 40105, 40131].includes(Number(j?.code)) || /invalid|expired|revoked/i.test(msg)) {
        throw new Error('TikTok Business session expired, reconnect TikTok Business.');
      }
      throw new Error(`${msg}, will retry.`);
    }
    const newAccess = String(d.access_token);
    const newRefresh = String(d.refresh_token || refresh);
    await updateSecret(s.refresh_token_secret_id, newRefresh);
    if (s.access_token_secret_id) await updateSecret(s.access_token_secret_id, newAccess);
    const rx = Number(d.refresh_token_expires_in);
    await patchExpiry(
      b.channel.id,
      new Date(Date.now() + Number(d.expires_in ?? 86400) * 1000),
      rx > 0 ? new Date(Date.now() + rx * 1000) : null,
    );
    info(`tiktok_business: refreshed token for channel ${b.channel.id}`);
    return newAccess;
  });
}

export function businessScopesOf(metadata: Record<string, any> | null | undefined): string[] {
  const raw = metadata?.ttScopes;
  if (!Array.isArray(raw)) return [];
  return raw.map((s) => String(s).trim()).filter(Boolean);
}

export function businessProfileFields(scopes: string[]): string[] {
  const s = new Set(scopes);
  const fields = ['display_name', 'profile_image'];
  if (s.has('user.info.username')) fields.push('username');
  if (s.has('user.info.profile')) fields.push('profile_deep_link', 'bio_description', 'is_verified');
  if (s.has('user.info.stats') || s.has('user.insights')) {
    fields.push('followers_count', 'following_count', 'total_likes', 'videos_count');
  }
  if (s.has('user.account.type')) fields.push('is_business_account', 'has_advanced_access');
  return fields;
}

export async function getBusinessProfile(
  token: string,
  businessId: string,
  scopes: string[],
): Promise<Record<string, any>> {
  const fields = businessProfileFields(scopes);
  try {
    return await businessRequest<Record<string, any>>({
      token,
      path: '/business/get/',
      query: { business_id: businessId, fields: JSON.stringify(fields) },
    });
  } catch (e) {
    // A token granted fewer scopes than metadata expects: basic profile still works.
    if (e instanceof MissingScope && fields.length > 2) {
      return businessRequest<Record<string, any>>({
        token,
        path: '/business/get/',
        query: { business_id: businessId, fields: JSON.stringify(['display_name', 'profile_image']) },
      });
    }
    throw e;
  }
}

export function businessVideoFields(scopes: string[]): string[] {
  const s = new Set(scopes);
  const fields = [
    'item_id', 'media_type', 'create_time', 'thumbnail_url', 'share_url', 'caption',
    'likes', 'comments', 'shares', 'video_views',
  ];
  if (s.has('video.insights')) {
    fields.push(
      'favorites', 'reach', 'total_time_watched', 'average_time_watched',
      'full_video_watched_rate', 'video_duration', 'profile_views', 'new_followers',
      'website_clicks', 'email_clicks', 'phone_number_clicks', 'address_clicks',
      'app_download_clicks',
    );
  }
  return fields;
}

/** TikTok Business video/list accepts max_count in [1, 20]. */
export const BUSINESS_MAX_COUNT = 20;

export function businessMaxCount(value?: number | null): number {
  const n = Math.floor(Number(value ?? BUSINESS_MAX_COUNT));
  if (!Number.isFinite(n)) return BUSINESS_MAX_COUNT;
  return Math.min(Math.max(n, 1), BUSINESS_MAX_COUNT);
}

export async function listBusinessVideos(
  token: string,
  businessId: string,
  scopes: string[],
  opts: { maxCount?: number; cursor?: number | string } = {},
): Promise<{ videos: Record<string, any>[]; has_more?: boolean; cursor?: number | string }> {
  const fields = businessVideoFields(scopes);
  const maxCount = businessMaxCount(opts.maxCount);
  try {
    const data = await businessRequest<any>({
      token,
      path: '/business/video/list/',
      query: {
        business_id: businessId,
        fields: JSON.stringify(fields),
        max_count: maxCount,
        cursor: opts.cursor,
      },
    });
    return data ?? {};
  } catch (e) {
    if (e instanceof MissingScope && fields.length > 10) {
      const basic = fields.slice(0, 10);
      const data = await businessRequest<any>({
        token,
        path: '/business/video/list/',
        query: {
          business_id: businessId,
          fields: JSON.stringify(basic),
          max_count: maxCount,
          cursor: opts.cursor,
        },
      });
      return data ?? {};
    }
    throw e;
  }
}

/** Fetch up to `limit` videos, paging because the API caps max_count at 20. */
export async function listBusinessVideosPaged(
  token: string,
  businessId: string,
  scopes: string[],
  limit: number,
): Promise<{ videos: Record<string, any>[] }> {
  const target = Math.max(1, Math.floor(Number(limit) || BUSINESS_MAX_COUNT));
  const videos: Record<string, any>[] = [];
  let cursor: number | string | undefined;
  for (let page = 0; page < 10 && videos.length < target; page += 1) {
    const data = await listBusinessVideos(token, businessId, scopes, {
      maxCount: Math.min(target - videos.length, BUSINESS_MAX_COUNT),
      cursor,
    });
    const batch = Array.isArray(data?.videos) ? data.videos : [];
    videos.push(...batch);
    const next = data?.cursor;
    if (!data?.has_more || next == null || String(next) === String(cursor ?? '') || !batch.length) break;
    cursor = next;
  }
  return { videos: videos.slice(0, target) };
}

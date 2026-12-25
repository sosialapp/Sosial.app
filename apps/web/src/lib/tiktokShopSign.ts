import { createHmac } from 'node:crypto';

/**
 * TikTok Shop's request signature: the path, then every query parameter
 * except sign and access_token in alphabetical order as key+value, then the
 * raw body, wrapped in the app secret on both sides and signed with it.
 */
export function signShopRequest(secret: string, path: string, query: Record<string, string>, body = ''): string {
  const params = Object.keys(query)
    .filter((k) => k !== 'sign' && k !== 'access_token')
    .sort()
    .map((k) => k + query[k])
    .join('');
  return createHmac('sha256', secret).update(secret + path + params + body + secret).digest('hex');
}

export interface ShopTokens {
  access: string;
  refresh: string;
  expiresAt: string;
  refreshExpiresAt: string | null;
  openId: string;
  /** 0 seller, 1 creator, 2/3 partner, 4/5 global selling. */
  userType: number;
  scopes: string[];
}

/** TikTok names these "expire_in" but sends the moment itself, in unix seconds. */
const at = (v: unknown): string | null => {
  const n = Number(v);
  return Number.isFinite(n) && n > 1_000_000_000 ? new Date(n * 1000).toISOString() : null;
};

/** Tokens from token/get or token/refresh; null when a needed part is missing. */
export function readTokens(data: unknown): ShopTokens | null {
  const d = (data ?? {}) as Record<string, unknown>;
  const expiresAt = at(d.access_token_expire_in);
  if (typeof d.access_token !== 'string' || !d.access_token || !expiresAt) return null;
  return {
    access: d.access_token,
    refresh: typeof d.refresh_token === 'string' ? d.refresh_token : '',
    expiresAt,
    refreshExpiresAt: at(d.refresh_token_expire_in),
    openId: String(d.open_id ?? ''),
    userType: d.user_type == null ? -1 : Number(d.user_type),
    scopes: Array.isArray(d.granted_scopes) ? d.granted_scopes.map(String) : [],
  };
}

export const creatorAuthUrl = (appKey: string, state: string): string =>
  `https://shop.tiktok.com/alliance/creator/auth?${new URLSearchParams({ app_key: appKey, state })}`;

/** Where a seller approves the app. Shops in the US need services.us.tiktokshop.com, not offered yet. */
export const sellerAuthUrl = (serviceId: string, state: string): string =>
  `https://services.tiktokshop.com/open/authorize?${new URLSearchParams({ service_id: serviceId, state })}`;

const name = (v: unknown): string => (typeof v === 'string' ? v.trim().replace(/^@+/, '').toLowerCase() : '');

/**
 * False when the Shop login is clearly another account than the channel.
 * TikTok's regular login never tells Sosial the username, so there is nothing
 * to compare for those channels and the card shows whose Shop it is instead.
 */
export function sameShopAccount(shopUsername: string, channelUsername: unknown): boolean {
  const want = name(channelUsername);
  return !want || want === name(shopUsername);
}

import 'server-only';
import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { channelManageError } from './channelAccess';
import { supabaseAdmin } from './supabase/admin';
import { readTokens, signShopRequest, type ShopTokens } from './tiktokShopSign';
import { isTikTokProvider } from './ttChoice';
import type { ShopLogin } from './tiktokShop';
import type { SellerShop } from './tiktokShopSeller';

const API = 'https://open-api.tiktokglobalshop.com';
const AUTH = 'https://auth.tiktok-shops.com/api/v2/token';
const TIMEOUT_MS = 15_000;

/** What went wrong, as the picker and the connect page tell people. */
export type ShopErrorCode = 'reconnect' | 'no_shop' | 'no_permission' | 'busy' | 'failed';

export class ShopError extends Error {
  constructor(readonly code: ShopErrorCode, detail: string) {
    super(detail);
  }
}

export function shopApp(): { key: string; secret: string } | null {
  const key = process.env.TIKTOK_SHOP_APP_KEY ?? '';
  const secret = process.env.TIKTOK_SHOP_APP_SECRET ?? '';
  return key && secret ? { key, secret } : null;
}

/**
 * Hidden until TikTok approves the app: only the accounts whose confirmed
 * email is in TIKTOK_SHOP_TESTERS (comma separated) see TikTok Shop, Sosial
 * admins included. An empty list means nobody. TIKTOK_SHOP_OPEN=1 opens it
 * to everyone.
 */
export async function shopOpenTo(sb: SupabaseClient): Promise<boolean> {
  if (!shopApp()) return false;
  if (process.env.TIKTOK_SHOP_OPEN === '1') return true;
  const testers = (process.env.TIKTOK_SHOP_TESTERS ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
  if (!testers.length) return false;
  const { data: { user } } = await sb.auth.getUser();
  return !!user?.email && !!user.email_confirmed_at && testers.includes(user.email.toLowerCase());
}

export interface ShopChannel {
  id: string;
  workspace_id: string;
  handle: string | null;
  metadata: Record<string, unknown> | null;
}

/** The TikTok channel, read as the signed-in person: null when it isn't theirs to see. */
export async function shopChannel(sb: SupabaseClient, id: string | null): Promise<ShopChannel | null> {
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  const { data } = await sb
    .from('connected_channels')
    .select('id, workspace_id, provider, status, handle, metadata')
    .eq('id', id)
    .neq('status', 'revoked')
    .maybeSingle();
  const row = data as (ShopChannel & { provider: string }) | null;
  return row && isTikTokProvider(row.provider) ? row : null;
}

export const canManageShop = async (sb: SupabaseClient, ch: ShopChannel): Promise<boolean> =>
  (await channelManageError(sb, ch.workspace_id)) === null;

export const stateHash = (state: string): string => createHash('sha256').update(state).digest('hex');

interface LoginRow {
  channel_id: string;
  username: string | null;
  avatar_url: string | null;
  account_type: string | null;
  region: string | null;
  permissions: string[];
  access_token_secret_id: string;
  refresh_token_secret_id: string;
  expires_at: string;
  refresh_expires_at: string | null;
}

async function loginRow(channelId: string): Promise<LoginRow | null> {
  const { data, error } = await supabaseAdmin()
    .from('tiktok_shop_logins')
    .select('channel_id, username, avatar_url, account_type, region, permissions, access_token_secret_id, refresh_token_secret_id, expires_at, refresh_expires_at')
    .eq('channel_id', channelId)
    .maybeSingle();
  if (error) throw new ShopError('failed', `login read: ${error.message}`);
  return data as LoginRow | null;
}

const past = (iso: string | null, marginMs = 0): boolean => !!iso && Date.parse(iso) <= Date.now() + marginMs;

export async function shopLogin(channelId: string): Promise<ShopLogin | null> {
  const row = await loginRow(channelId);
  if (!row) return null;
  return {
    username: row.username ?? '',
    avatar: row.avatar_url ?? '',
    region: row.region ?? '',
    ownShop: ownShop(row.account_type),
    photos: row.permissions.some((p) => p.startsWith('PHOTO_SHOPPABLE_PERMISSION')),
    expired: past(row.refresh_expires_at),
  };
}

/** Accounts that belong to a shop can list that shop's own products. */
const ownShop = (type: string | null): boolean =>
  type === 'TIKTOK_SHOP_OFFICIAL_ACCOUNT' || type === 'TIKTOK_MARKETING_ACCOUNT';

/* ------------------------------ TikTok calls ------------------------------ */

interface Answer {
  code: number;
  message: string;
  requestId: string;
  data: unknown;
}

/** Never put the URL in an error: the token calls carry the secret in it. */
async function send(url: string, init: RequestInit, what: string): Promise<Answer> {
  let r: Response;
  try {
    r = await fetch(url, { ...init, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new ShopError('failed', `${what}: no answer`);
  }
  const j = (await r.json().catch(() => null)) as Record<string, unknown> | null;
  if (!j || typeof j.code !== 'number') throw new ShopError('failed', `${what}: HTTP ${r.status}`);
  return { code: j.code, message: String(j.message ?? ''), requestId: String(j.request_id ?? ''), data: j.data };
}

async function tokenCall(path: 'get' | 'refresh', params: Record<string, string>): Promise<Answer> {
  const app = shopApp();
  if (!app) throw new ShopError('failed', 'not configured');
  const qs = new URLSearchParams({ app_key: app.key, app_secret: app.secret, ...params });
  return send(`${AUTH}/${path}?${qs}`, { method: 'GET' }, `token ${path}`);
}

export async function exchangeShopCode(code: string): Promise<ShopTokens> {
  // "authorized_code" is TikTok Shop's own spelling, not a typo.
  const a = await tokenCall('get', { auth_code: code, grant_type: 'authorized_code' });
  const tokens = a.code === 0 ? readTokens(a.data) : null;
  if (!tokens?.refresh || !tokens.openId) {
    throw new ShopError('failed', `token get ${a.code} ${a.message} ${a.requestId}`);
  }
  return tokens;
}

const EXPIRED_TOKEN = 105002;

/** One signed GET. Throws a ShopError the UI has words for. */
export async function shopGet(token: string, path: string, query: Record<string, string>): Promise<unknown> {
  const app = shopApp();
  if (!app) throw new ShopError('failed', 'not configured');
  const q: Record<string, string> = { ...query, app_key: app.key, timestamp: String(Math.floor(Date.now() / 1000)) };
  q.sign = signShopRequest(app.secret, path, q);
  const a = await send(
    `${API}${path}?${new URLSearchParams(q)}`,
    { headers: { 'content-type': 'application/json', 'x-tts-access-token': token } },
    path,
  );
  if (a.code === 0) return a.data;
  const code: ShopErrorCode =
    a.code === EXPIRED_TOKEN
      ? 'reconnect'
      : a.code === 16015006 || a.code === 16015007
        ? 'no_shop'
        : a.code === 105005 || a.code === 16501011
          ? 'no_permission'
          : 'failed';
  throw new ShopError(code, `${path} ${a.code} ${a.message} ${a.requestId}`);
}

/* --------------------------------- tokens --------------------------------- */

/** Refresh a day early: tokens last about a week. */
const EARLY_MS = 86_400_000;

async function readSecret(id: string): Promise<string> {
  const { data, error } = await supabaseAdmin().rpc('vault_read_secret', { secret_id: id });
  if (error || typeof data !== 'string' || !data) throw new ShopError('failed', 'vault read');
  return data;
}

/** One login's tokens: a creator's channel (p330) or a team's seller (p332). */
interface TokenStore {
  row: Pick<LoginRow, 'access_token_secret_id' | 'refresh_token_secret_id' | 'expires_at' | 'refresh_expires_at'>;
  /** True for the one request that may refresh now. */
  claim: () => Promise<boolean>;
  release: () => PromiseLike<unknown>;
  /** False when the login was replaced or removed meanwhile. */
  rotate: (next: ShopTokens) => Promise<boolean>;
}

async function freshToken(store: TokenStore | null, force: boolean): Promise<string> {
  if (!store || past(store.row.refresh_expires_at)) throw new ShopError('reconnect', 'no usable login');
  const { row, claim, release, rotate } = store;
  if (!force && !past(row.expires_at, EARLY_MS)) return readSecret(row.access_token_secret_id);
  const usable = !force && !past(row.expires_at, 60_000);

  if (!(await claim())) {
    // Another request is refreshing: the current token still works, or try again in a moment.
    if (usable) return readSecret(row.access_token_secret_id);
    throw new ShopError('busy', 'refresh in progress');
  }
  // A refresh that failed must not make the next request wait for the lease.
  let a: Answer;
  try {
    const refresh = await readSecret(row.refresh_token_secret_id);
    a = await tokenCall('refresh', { refresh_token: refresh, grant_type: 'refresh_token' });
  } catch (e) {
    await release();
    // TikTok unreachable: use what we have.
    if (usable) return readSecret(row.access_token_secret_id);
    throw e;
  }
  const next = a.code === 0 ? readTokens(a.data) : null;
  if (!next) {
    console.error(`[tiktok-shop] refresh ${a.code} ${a.message} ${a.requestId}`);
    await release();
    if (usable) return readSecret(row.access_token_secret_id);
    throw new ShopError('reconnect', `token refresh ${a.code}`);
  }
  // Reconnected or disconnected meanwhile: this token belongs to the old login.
  if (!(await rotate(next))) throw new ShopError('busy', 'login changed');
  return next.access;
}

const rotated = ({ data, error }: { data: unknown; error: { message: string } | null }): boolean => {
  if (error) throw new ShopError('failed', `refresh save: ${error.message}`);
  return data === true;
};

/** A signed GET with a login's token, refreshed when TikTok says it ran out. */
async function getWith(load: () => Promise<TokenStore | null>, path: string, query: Record<string, string>): Promise<unknown> {
  try {
    return await shopGet(await freshToken(await load(), false), path, query);
  } catch (e) {
    if (!(e instanceof ShopError) || !e.message.includes(` ${EXPIRED_TOKEN} `)) throw e;
    return shopGet(await freshToken(await load(), true), path, query);
  }
}

/** With the channel's own creator login. */
export const shopGetFor = (channelId: string, path: string, query: Record<string, string>): Promise<unknown> =>
  getWith(async () => {
    const row = await loginRow(channelId);
    const admin = supabaseAdmin();
    return row && {
      row,
      claim: async () => (await admin.rpc('claim_tiktok_shop_refresh', { p_channel: channelId })).data === true,
      release: () => admin.from('tiktok_shop_logins').update({ refreshing_until: null }).eq('channel_id', channelId),
      rotate: async (next) =>
        rotated(
          await admin.rpc('rotate_tiktok_shop_login', {
            p_channel: channelId,
            p_access_secret_id: row.access_token_secret_id,
            p_access: next.access,
            p_refresh: next.refresh,
            p_expires_at: next.expiresAt,
            p_refresh_expires_at: next.refreshExpiresAt,
          }),
        ),
    };
  }, path, query);

/* ------------------------------ seller logins ----------------------------- */

/** The app's id on TikTok's seller approval page. Unset = sellers cannot connect. */
export const shopServiceId = (): string => process.env.TIKTOK_SHOP_SERVICE_ID ?? '';

/** The team id, when the signed-in person is in that team. */
export async function shopTeam(sb: SupabaseClient, id: string | null): Promise<string | null> {
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return null;
  const { data } = await sb
    .from('workspace_members')
    .select('workspace_id')
    .eq('workspace_id', id)
    .eq('user_id', user.id)
    .eq('status', 'active')
    .maybeSingle();
  return data ? id : null;
}

export interface SellerRow {
  id: string;
  shops: SellerShop[];
  refresh_expires_at: string | null;
}

export async function sellerRows(workspaceId: string): Promise<SellerRow[]> {
  const { data, error } = await supabaseAdmin()
    .from('tiktok_shop_sellers')
    .select('id, shops, refresh_expires_at')
    .eq('workspace_id', workspaceId)
    .order('created_at');
  if (error) throw new ShopError('failed', `sellers read: ${error.message}`);
  return data as SellerRow[];
}

/**
 * The shops whose numbers this person may see (p345). A shop's sales are not
 * split by channel, so a teammate with only some channels sees none of them.
 */
export async function visibleSellerRows(sb: SupabaseClient, workspaceId: string): Promise<SellerRow[]> {
  const { data: all, error } = await sb.rpc('sees_all_channels', { p_workspace: workspaceId });
  if (error) throw new ShopError('failed', `channel access: ${error.message}`);
  return all === true ? sellerRows(workspaceId) : [];
}

export const sellerExpired = (row: SellerRow): boolean => past(row.refresh_expires_at);

/** With one seller login. Only call it with a row read for the person's own team. */
export const sellerGetFor = (sellerId: string, path: string, query: Record<string, string>): Promise<unknown> =>
  getWith(async () => {
    const admin = supabaseAdmin();
    const { data, error } = await admin
      .from('tiktok_shop_sellers')
      .select('access_token_secret_id, refresh_token_secret_id, expires_at, refresh_expires_at')
      .eq('id', sellerId)
      .maybeSingle();
    if (error) throw new ShopError('failed', `seller read: ${error.message}`);
    return data && {
      row: data as TokenStore['row'],
      claim: async () => (await admin.rpc('claim_tiktok_shop_seller_refresh', { p_seller: sellerId })).data === true,
      release: () => admin.from('tiktok_shop_sellers').update({ refreshing_until: null }).eq('id', sellerId),
      rotate: async (next) =>
        rotated(
          await admin.rpc('rotate_tiktok_shop_seller', {
            p_seller: sellerId,
            p_access: next.access,
            p_refresh: next.refresh,
            p_expires_at: next.expiresAt,
            p_refresh_expires_at: next.refreshExpiresAt,
          }),
        ),
    };
  }, path, query);

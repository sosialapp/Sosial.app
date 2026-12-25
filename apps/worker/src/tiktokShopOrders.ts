/**
 * TikTok Shop orders (p331): reads what a connected creator login sold and
 * keeps one row per product line, for orders and commission per video.
 *
 * An order changes until its commission settles, so recent ones are reread
 * every hour and older ones once a day.
 */
import { callRpc, rest, type Job } from './db';
import { env } from './env';
import { info, warn } from './logger';
import { shopCall, ShopNoAnswer, ShopPostError, ShopRefused } from './tiktokShop';

const PATH = '/affiliate_creator/202410/orders/search';
const DAY_MS = 86_400_000;
const RECENT_DAYS = 30;
const SETTLING_DAYS = 120;
/** Stop before the worker's 120 s job limit. */
const BUDGET_MS = 90_000;
const BUSY_CODES = [36009003, 38007001];

export type ShopOrderState = 'unpaid' | 'pending' | 'settled' | 'refunded';

export interface ShopOrderRow {
  order_id: string;
  line: number;
  ordered_at: string;
  state: ShopOrderState;
  content_type: string;
  content_id: string;
  product_id: string;
  product_name: string;
  quantity: number;
  returned: number;
  currency: string;
  expected: number | null;
  earned: number | null;
}

/**
 * TikTok sends money as local text: "Rp1.900" is 1900, "RM9.90" is 9.9,
 * "1.234,50" is 1234.5. A last group of three digits is a thousands group.
 */
export function shopMoney(raw: unknown): number | null {
  const s = String(raw ?? '').replace(/[\s'’]/g, '');
  const m = /\d[\d.,]*/.exec(s);
  if (!m) return null;
  const digits = m[0].replace(/[.,]+$/, '');
  const cut = Math.max(digits.lastIndexOf('.'), digits.lastIndexOf(','));
  let n: number;
  if (cut < 0) n = Number(digits);
  else {
    const sep = digits[cut];
    const whole = digits.slice(0, cut).replace(/[.,]/g, '');
    const tail = digits.slice(cut + 1);
    const grouped = digits.indexOf(sep) !== cut || (tail.length === 3 && Number(whole) > 0);
    n = Number(grouped ? whole + tail : `${whole}.${tail}`);
  }
  if (!Number.isFinite(n)) return null;
  return s.slice(0, m.index).includes('-') ? -n : n;
}

/** "To-SETTLE", "AWAITING PAYMENT"…: TikTok's own spelling varies. */
export function shopOrderState(raw: unknown): ShopOrderState {
  const s = String(raw ?? '').toUpperCase().replace(/[^A-Z]/g, '');
  if (s === 'SETTLED') return 'settled';
  if (s === 'REFUNDED') return 'refunded';
  if (s === 'AWAITINGPAYMENT') return 'unpaid';
  return 'pending';
}

const count = (v: unknown): number => Math.max(0, Math.trunc(Number(v)) || 0);
const text = (v: unknown, max = 200): string => String(v ?? '').slice(0, max);

export function readShopOrders(data: any): ShopOrderRow[] {
  const byOrder = new Map<string, ShopOrderRow[]>();
  for (const o of Array.isArray(data?.orders) ? data.orders : []) {
    const id = text(o?.id);
    const at = Number(o?.create_time);
    if (!id || !(at > 0)) continue;
    const state = shopOrderState(o.status);
    byOrder.set(id, (Array.isArray(o.skus) ? o.skus : []).map((s: any, line: number): ShopOrderRow => {
      const quantity = count(s?.quantity);
      // A returned item is usually refunded too: count it once.
      const back = Math.max(count(s?.refunded_quantity), count(s?.returned_quantity));
      return {
        order_id: id,
        line,
        ordered_at: new Date(at * 1000).toISOString(),
        state,
        content_type: text(s?.content_type, 40).toUpperCase(),
        content_id: text(s?.content_id, 64),
        product_id: text(s?.product_id, 64),
        product_name: text(s?.product_name),
        quantity,
        returned: state === 'refunded' ? quantity : Math.min(back, quantity),
        currency: text(s?.actual_commission?.currency || s?.estimated_commission?.currency || s?.price?.currency, 8).toUpperCase(),
        expected: shopMoney(s?.estimated_commission?.amount),
        earned: shopMoney(s?.actual_commission?.amount),
      };
    }));
  }
  return [...byOrder.values()].flat();
}

interface SyncRow {
  access_token_secret_id: string;
  orders_full_at: string | null;
}

export async function handleSyncShopOrders(job: Job): Promise<void> {
  const channelId = String(job.payload?.channel_id ?? '');
  if (!channelId || !env('TIKTOK_SHOP_APP_KEY') || !env('TIKTOK_SHOP_APP_SECRET')) return;
  const at = `/rest/v1/tiktok_shop_logins?channel_id=eq.${encodeURIComponent(channelId)}`;
  const login = (await rest<SyncRow[]>(`${at}&select=access_token_secret_id,orders_full_at`))?.[0];
  if (!login) return; // disconnected meanwhile
  // Only the login this run started with: a reconnect starts its own history.
  const note = (body: Record<string, unknown>) =>
    rest(`${at}&access_token_secret_id=eq.${login.access_token_secret_id}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify(body),
    });

  const started = Date.now();
  await note({ orders_tried_at: new Date(started).toISOString() });
  const lastFull = login.orders_full_at ? Date.parse(login.orders_full_at) : 0;
  const full = started - lastFull > DAY_MS;
  const days = !lastFull ? 0 : full ? SETTLING_DAYS : RECENT_DAYS;
  const json = days ? { create_time_ge: Math.floor((started - days * DAY_MS) / 1000) } : {};

  let page = '';
  let saved = 0;
  let partial = false;
  try {
    for (;;) {
      const d = await shopCall(channelId, { path: PATH, query: { page_size: '100', ...(page ? { page_token: page } : {}) }, json });
      const rows = readShopOrders(d);
      if (rows.some((r) => r.expected === null || (r.state === 'settled' && r.earned === null))) {
        warn(`tiktok_shop orders ${channelId}: some commission amounts could not be read`);
      }
      if (rows.length) {
        const kept = await callRpc<boolean>('save_tiktok_shop_orders', {
          p_channel: channelId,
          p_login: login.access_token_secret_id,
          p_rows: rows,
        });
        if (kept !== true) return; // reconnected meanwhile
        saved += rows.length;
      }
      const next = String(d?.next_page_token ?? '');
      if (!next || next === page) break;
      page = next;
      if (Date.now() - started > BUDGET_MS) {
        partial = true;
        warn(`tiktok_shop orders ${channelId}: stopped after ${saved} lines, more remain`);
        break;
      }
    }
  } catch (e) {
    // Trying again can't help until the person connects again or TikTok allows it.
    if (e instanceof ShopRefused && !BUSY_CODES.includes(e.code)) return void (await note({ orders_error: 'refused' }));
    if (e instanceof ShopPostError && e.kind === 'permanent') return void (await note({ orders_error: 'reconnect' }));
    if (e instanceof ShopNoAnswer || e instanceof ShopRefused || e instanceof ShopPostError) {
      throw new Error(`TikTok Shop orders: ${e.message}`);
    }
    throw e;
  }
  const now = new Date().toISOString();
  await note({
    orders_synced_at: now,
    orders_error: null,
    // Only a run over the older orders says whether all of them fit.
    ...(full ? { orders_full_at: now, orders_partial: partial } : {}),
  });
  if (saved) info(`tiktok_shop orders ${channelId}: ${saved} lines`);
}

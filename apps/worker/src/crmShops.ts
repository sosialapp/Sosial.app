/**
 * A WooCommerce shop in the CRM (p381): reads what changed in the shop's
 * orders, oldest change first, and hands them to the database. The shop tells
 * us when to look (three webhooks); a look about every hour catches what those
 * missed, and switches them on again when WooCommerce gave up on them.
 *
 * Sosial only reads orders. The only things it writes in a shop are its own
 * webhooks.
 */
import { callRpc, type Job } from './db';
import { env } from './env';
import { info, warn } from './logger';
import { publicHostProblem } from './publicHost';

const PAGE = 100;
/** Stop before the worker's 120 s job limit, and go on in a next job. */
const BUDGET_MS = 75_000;
const CALL_MS = 25_000;
const MAX_BYTES = 12 * 1024 * 1024;
const TOPICS = ['order.created', 'order.updated', 'order.deleted'];
/** Only what the CRM shows: no street, no IP address, no payment details. */
const FIELDS = [
  'id', 'number', 'status', 'currency', 'total', 'date_created_gmt', 'date_modified_gmt', 'date_paid_gmt', 'line_items', 'refunds',
  'billing.first_name', 'billing.last_name', 'billing.company', 'billing.email', 'billing.phone', 'billing.country',
].join(',');

export interface ShopKeys { key: string; secret: string; hook: string }
interface Bundle {
  url: string;
  active: boolean;
  /** The team still has the CRM. */
  open: boolean;
  keys: ShopKeys;
  since: string;
  cursor: string | null;
  hooks: boolean;
  synced: string | null;
}

/** key: refused, down: no answer, odd: an answer we cannot read. Never holds the address, which can carry the keys. */
export class ShopProblem extends Error {
  constructor(readonly kind: 'key' | 'down' | 'odd', message: string) {
    super(message);
  }
}

export type OrderState = 'open' | 'paid' | 'refunded' | 'cancelled' | 'gone' | 'unknown';
export interface ShopOrder {
  id: string;
  number: string;
  state: OrderState;
  status: string;
  total: string;
  refunded: string;
  currency: string;
  title: string;
  name: string;
  email: string;
  phone: string;
  country: string;
  created: string;
  modified: string;
  paid: string | null;
  link: string;
}

const STATES: Record<string, OrderState> = {
  processing: 'paid', completed: 'paid', pending: 'open', 'on-hold': 'open', failed: 'open', refunded: 'refunded', cancelled: 'cancelled', trash: 'gone',
};
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-', hellip: '...' };

/** "Tom &#038; Co" is "Tom & Co". */
export const plain = (v: unknown): string =>
  String(v ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
      const n = e[0] !== '#' ? NaN : /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      if (Number.isNaN(n)) return ENTITIES[e.toLowerCase()] ?? all;
      return n > 31 && n < 0x110000 ? String.fromCodePoint(n) : ' ';
    })
    .replace(/\s+/g, ' ')
    .trim();

/** "Pink tote bag x2, Linen scarf", or the first few "and 3 more". */
export function orderTitle(items: unknown): string {
  const names = (Array.isArray(items) ? items : []).map((i: any) => {
    const n = Number(i?.quantity);
    return `${plain(i?.name).slice(0, 80)}${n > 1 ? ` x${n}` : ''}`;
  }).filter((n) => n.trim());
  for (let keep = names.length; keep > 1; keep--) {
    const t = names.slice(0, keep).join(', ') + (keep < names.length ? ` and ${names.length - keep} more` : '');
    if (t.length <= 100) return t;
  }
  return names.length > 1 ? `${names[0]} and ${names.length - 1} more` : names[0] ?? '';
}

/** WooCommerce writes UTC without saying so. */
const utc = (v: unknown): string | null => {
  const t = Date.parse(`${String(v ?? '')}${/(Z|[+-]\d\d:?\d\d)$/.test(String(v ?? '')) ? '' : 'Z'}`);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};
const cut = (v: unknown, max: number): string => String(v ?? '').trim().slice(0, max);

/** An order as the CRM keeps it. Null: a checkout nobody finished, or not an order. */
export function readOrder(o: any, shopUrl: string): ShopOrder | null {
  const status = cut(o?.status, 40);
  const created = utc(o?.date_created_gmt);
  const modified = utc(o?.date_modified_gmt) ?? created;
  if (!/^\d+$/.test(String(o?.id ?? '')) || !created || !modified || !status || status === 'checkout-draft' || status === 'auto-draft') return null;
  const paid = utc(o.date_paid_gmt);
  const back = (Array.isArray(o.refunds) ? o.refunds : []).reduce((n: number, r: any) => n + Math.abs(Number(r?.total) || 0), 0);
  const b = o.billing ?? {};
  return {
    id: String(o.id),
    number: cut(o.number || o.id, 40),
    // "shipped", "packed": other plugins add their own words. The date of payment then tells.
    state: STATES[status] ?? (paid ? 'paid' : 'unknown'),
    status,
    total: cut(o.total, 30) || '0',
    refunded: String(Math.round(back * 100) / 100),
    currency: cut(o.currency, 3).toLowerCase(),
    title: orderTitle(o.line_items),
    name: plain(`${b.first_name ?? ''} ${b.last_name ?? ''}`).slice(0, 80) || plain(b.company).slice(0, 80),
    email: cut(b.email, 320),
    phone: cut(b.phone, 40),
    country: cut(b.country, 2),
    created,
    modified,
    paid,
    link: `${shopUrl}/wp-admin/post.php?post=${o.id}&action=edit`,
  };
}

async function readText(res: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const c of res.body as any as AsyncIterable<Uint8Array>) {
    size += c.length;
    if (size > MAX_BYTES) throw new ShopProblem('odd', 'the answer is too large');
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** One call to the shop's WooCommerce API. */
export async function wooCall<T>(shop: { url: string; keys: ShopKeys }, path: string, query: Record<string, string> = {}, init: { method?: string; body?: unknown } = {}): Promise<T> {
  // Names can change where they point: looked up again on every call, and redirects are never followed.
  const host = new URL(shop.url).hostname;
  if (await publicHostProblem(host)) throw new ShopProblem('down', `${host} has no public address`);
  const call = async (inUrl: boolean): Promise<Response> => {
    const u = new URL(`${shop.url}/wp-json/wc/v3/${path}`);
    for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
    if (inUrl) {
      u.searchParams.set('consumer_key', shop.keys.key);
      u.searchParams.set('consumer_secret', shop.keys.secret);
    }
    try {
      return await fetch(u, {
        method: init.method ?? 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(CALL_MS),
        headers: {
          Accept: 'application/json',
          'User-Agent': 'Sosial/1.0',
          ...(inUrl ? {} : { Authorization: `Basic ${Buffer.from(`${shop.keys.key}:${shop.keys.secret}`).toString('base64')}` }),
          ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: init.body ? JSON.stringify(init.body) : undefined,
      });
    } catch (e: any) {
      throw new ShopProblem('down', e?.name === 'TimeoutError' ? 'no answer in time' : 'could not reach the shop');
    }
  };
  let res = await call(false);
  // Some servers drop the header before WooCommerce sees it; WooCommerce then takes the keys in the address.
  if (res.status === 401) res = await call(true);
  let text: string;
  try {
    text = await readText(res);
  } catch (e) {
    throw e instanceof ShopProblem ? e : new ShopProblem('down', 'the answer broke off');
  }
  let data: any = null;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch { /* a page instead of data */ }
  if (res.ok && data !== null) return data as T;
  const code = cut(data?.code, 80);
  if (res.status === 401 || (res.status === 403 && /^woocommerce_|^rest_/.test(code))) throw new ShopProblem('key', `refused (${res.status} ${code})`);
  if (res.ok || res.status === 404 || (res.status >= 300 && res.status < 400)) throw new ShopProblem('odd', `answered ${res.status} ${code}`);
  throw new ShopProblem('down', `answered ${res.status} ${code}`);
}

interface Hook { id: number; status: string; topic: string; delivery_url: string }
const hookUrl = (shopId: string): string => {
  const base = (env('CRM_SHOP_HOOK_BASE') || env('WORKER_SITE_URL')).replace(/\/+$/, '');
  if (!base) throw new Error('Set WORKER_SITE_URL so your shop knows where to send its orders.');
  return `${base}/api/shops/woocommerce/${shopId}`;
};

const ourHooks = async (shop: Bundle, shopId: string): Promise<Hook[]> =>
  (await wooCall<Hook[]>(shop, 'webhooks', { per_page: '100', _fields: 'id,status,topic,delivery_url' })).filter((h) => h.delivery_url === hookUrl(shopId));

/** Three webhooks of ours, switched on. fresh: just connected, so they sign with a new secret. */
export async function keepHooks(shop: Bundle, shopId: string, fresh: boolean): Promise<void> {
  let have = await ourHooks(shop, shopId);
  if (fresh) {
    for (const h of have) await wooCall(shop, `webhooks/${h.id}`, { force: 'true' }, { method: 'DELETE' });
    have = [];
  }
  for (const topic of TOPICS) {
    const h = have.find((x) => x.topic === topic);
    if (!h) {
      await wooCall(shop, 'webhooks', {}, { method: 'POST', body: { name: 'Sosial', topic, status: 'active', delivery_url: hookUrl(shopId), secret: shop.keys.hook } });
    } else if (h.status !== 'active') {
      await wooCall(shop, `webhooks/${h.id}`, {}, { method: 'PUT', body: { status: 'active' } });
    }
  }
}

/** Everything that changed since the last look. False: there is more, the time is up. */
export async function readOrders(shop: Bundle, shopId: string, until: number): Promise<boolean> {
  const save = async (list: any[], cursor: string | null): Promise<void> => {
    const orders = list.map((o) => readOrder(o, shop.url)).filter((o): o is ShopOrder => !!o);
    if (!orders.length && !cursor) return;
    const bad = await callRpc<number>('crm_shop_save', { p_shop: shopId, p_orders: orders, p_cursor: cursor });
    if (bad) warn(`crm shop ${shopId}: ${bad} of ${orders.length} orders could not be saved`);
  };
  const base = { per_page: String(PAGE), dates_are_gmt: 'true', _fields: FIELDS };
  const wp = (iso: string) => iso.slice(0, 19);
  let cursor = new Date(shop.cursor ?? shop.since).toISOString();
  let page = 1;
  for (;;) {
    // From a second before, as the shop counts in whole seconds. What comes twice is saved once.
    const list = await wooCall<any[]>(shop, 'orders', {
      ...base, status: 'any', after: wp(shop.since), modified_after: wp(new Date(Date.parse(cursor) - 1000).toISOString()), orderby: 'modified', order: 'asc', page: String(page),
    });
    if (!Array.isArray(list)) throw new ShopProblem('odd', 'no list of orders');
    const last = utc(list[list.length - 1]?.date_modified_gmt);
    await save(list, last);
    if (list.length < PAGE) break;
    // Start again from the last change, not from page 2: an order that changes meanwhile would push another one out of sight.
    if (last && last > cursor) {
      cursor = last;
      page = 1;
    } else page += 1;
    if (Date.now() > until) return false;
  }
  // The trash is not in "any". The latest hundred is plenty for an hour.
  const gone = await wooCall<any[]>(shop, 'orders', { ...base, status: 'trash', orderby: 'modified', order: 'desc' });
  if (Array.isArray(gone)) await save(gone, null);
  return true;
}

export async function handleSyncCrmShop(job: Job): Promise<void> {
  const shopId = String(job.payload?.shop_id ?? '');
  if (!shopId) throw new Error(`job ${job.id}: sync_crm_shop needs a shop_id`);
  const until = Date.now() + BUDGET_MS;
  const shop = await callRpc<Bundle | null>('crm_shop_bundle', { p_shop: shopId });
  if (!shop) return; // gone, or its keys are

  if (!shop.active) {
    // Disconnected: our webhooks out of the shop, then forget its keys. A shop that is away switches them off by itself.
    try {
      for (const h of await ourHooks(shop, shopId)) await wooCall(shop, `webhooks/${h.id}`, { force: 'true' }, { method: 'DELETE' });
    } catch (e: any) {
      info(`crm shop ${shopId}: webhooks not removed: ${String(e?.message ?? e)}`);
    }
    return void (await callRpc('crm_shop_forget', { p_shop: shopId }));
  }
  if (!shop.open) return; // no Ultimate plan now; it goes on where it stopped

  const done = (error: string | null, full: boolean, hooks: boolean) =>
    callRpc('crm_shop_done', { p_shop: shopId, p_error: error, p_full: full, p_hooks: hooks });
  let hooks = shop.hooks;
  try {
    if (!hooks || !shop.synced || Date.now() - Date.parse(shop.synced) > 45 * 60_000) {
      try {
        await keepHooks(shop, shopId, !hooks);
        hooks = true;
      } catch (e: any) {
        if (e instanceof ShopProblem && e.kind === 'down') throw e;
        // Keys that may only read: the hourly look still brings the orders.
        warn(`crm shop ${shopId}: webhooks: ${String(e?.message ?? e)}`);
      }
    }
    const full = await readOrders(shop, shopId, until);
    await done(null, full, hooks);
    if (!full) await callRpc('crm_shop_poke', { p_shop: shopId, p_seconds: 5 });
  } catch (e) {
    if (!(e instanceof ShopProblem)) throw e;
    warn(`crm shop ${shopId}: ${e.message}`);
    // No retry of the job: the next hourly look tries again.
    await done(e.kind, false, hooks);
  }
}

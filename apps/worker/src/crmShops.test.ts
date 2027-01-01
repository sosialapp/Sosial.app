import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('./db', () => ({ callRpc: (...a: unknown[]) => rpc(...a) }));
vi.mock('./publicHost', () => ({ publicHostProblem: async () => null }));
import { handleSyncCrmShop, keepHooks, orderTitle, plain, readOrder, readOrders, wooCall } from './crmShops';

const shop = { url: 'https://kedai.com', active: true, open: true, keys: { key: 'ck_1', secret: 'cs_2', hook: 'h' }, since: '2025-12-30T00:00:00Z', cursor: null, hooks: true, synced: new Date().toISOString() };
const order = (id: number, at: string, o = {}) => ({ id, number: String(id), status: 'completed', currency: 'MYR', total: '10.00', date_created_gmt: at, date_modified_gmt: at, date_paid_gmt: at, line_items: [{ name: 'Mug', quantity: 1 }], refunds: [], billing: { first_name: 'Aina', email: 'a@example.com' }, ...o });

let calls: { method: string; url: URL; auth: boolean }[];
const serve = (answer: (u: URL, method: string) => [number, unknown]) => {
  vi.stubGlobal('fetch', async (u: URL, i: RequestInit) => {
    calls.push({ method: i.method ?? 'GET', url: u, auth: 'Authorization' in (i.headers as object) });
    const [status, body] = answer(u, i.method ?? 'GET');
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  });
};
beforeEach(() => {
  calls = [];
  rpc.mockReset().mockResolvedValue(0);
});
afterEach(() => vi.unstubAllGlobals());

describe('an order as the CRM keeps it', () => {
  it('reads names as people see them', () => {
    expect(plain('Tom &#038; Co <b>x</b>&nbsp;')).toBe('Tom & Co x');
    expect(orderTitle([{ name: 'Tote', quantity: 2 }, { name: 'Scarf', quantity: 1 }])).toBe('Tote x2, Scarf');
    const many = orderTitle(Array.from({ length: 9 }, (_, i) => ({ name: `A rather long product name ${i}`, quantity: 1 })));
    expect(many.length).toBeLessThanOrEqual(100);
    expect(many).toMatch(/ and \d more$/);
    expect(orderTitle(null)).toBe('');
  });
  it('knows paid from unpaid, also with words of other plugins', () => {
    const at = '2026-12-01T10:00:00';
    const state = (status: string, paid: string | null = null) => readOrder(order(1, at, { status, date_paid_gmt: paid }), shop.url)?.state;
    expect(['processing', 'on-hold', 'cancelled', 'refunded', 'trash'].map((s) => state(s))).toEqual(['paid', 'open', 'cancelled', 'refunded', 'gone']);
    expect(state('shipped', at)).toBe('paid');
    expect(state('quote')).toBe('unknown');
    expect(state('checkout-draft')).toBeUndefined();
  });
  it('keeps UTC times and adds up what was given back', () => {
    const o = readOrder(order(7, '2026-12-01T10:00:00', { refunds: [{ total: '-3.10' }, { total: '-1.20' }] }), shop.url)!;
    expect(o.created).toBe('2026-12-01T10:00:00.000Z');
    expect(o.refunded).toBe('4.3');
    expect(o.link).toBe('https://kedai.com/wp-admin/post.php?post=7&action=edit');
  });
});

describe('reading a shop', () => {
  it('goes on from the last change, and turns the page when many changed in the same second', async () => {
    const same = Array.from({ length: 100 }, (_, i) => order(i + 1, '2026-12-01T10:00:00'));
    const pages: Record<string, unknown[]> = { 1: same, 2: [order(101, '2026-12-01T10:00:00')] };
    serve((u) => [200, u.searchParams.get('status') === 'trash' ? [] : pages[u.searchParams.get('page')!]]);
    expect(await readOrders(shop, 's1', Date.now() + 9999)).toBe(true);
    expect(calls.map((c) => c.url.searchParams.get('page'))).toEqual(['1', '1', '2', null]);
    expect(calls[1].url.searchParams.get('modified_after')).toBe('2026-12-01T09:59:59');
    expect(rpc.mock.calls.flatMap((c) => c[1].p_orders).some((o) => o.id === '101')).toBe(true);
  });
  it('stops when the time is up', async () => {
    serve(() => [200, Array.from({ length: 100 }, (_, i) => order(i + 1, '2026-12-01T10:00:00'))]);
    expect(await readOrders(shop, 's1', Date.now() - 1)).toBe(false);
  });
  it('asks for no address and no payment details', async () => {
    serve(() => [200, []]);
    await readOrders(shop, 's1', Date.now() + 9999);
    expect(calls[0].url.searchParams.get('_fields')).not.toMatch(/address|ip|payment|shipping/);
  });
  it('tells refused keys from a shop that is away, and never names the keys', async () => {
    serve(() => [401, { code: 'woocommerce_rest_cannot_view' }]);
    await expect(wooCall(shop, 'orders')).rejects.toMatchObject({ kind: 'key' });
    expect(calls.map((c) => c.auth)).toEqual([true, false]);
    serve(() => [503, 'busy']);
    await expect(wooCall(shop, 'orders')).rejects.toMatchObject({ kind: 'down' });
    serve(() => [200, '<html>hello</html>']);
    const e: any = await wooCall(shop, 'orders').catch((x) => x);
    expect(e.kind).toBe('odd');
    expect(e.message).not.toMatch(/cs_2/);
  });
});

describe('the webhooks', () => {
  const ours = 'https://example.com/api/shops/woocommerce/s1';
  beforeEach(() => void vi.stubEnv('WORKER_SITE_URL', 'https://example.com'));
  afterEach(() => void vi.unstubAllEnvs());
  it('makes the missing one and switches on the one that stopped, and leaves others alone', async () => {
    serve((_u, m) => [200, m === 'GET' ? [
      { id: 1, status: 'disabled', topic: 'order.created', delivery_url: ours }, { id: 2, status: 'active', topic: 'order.updated', delivery_url: ours },
      { id: 3, status: 'active', topic: 'order.deleted', delivery_url: 'https://other.app/hook' },
    ] : {}]);
    await keepHooks(shop, 's1', false);
    expect(calls.slice(1).map((c) => `${c.method} ${c.url.pathname.split('/v3/')[1]}`)).toEqual(['PUT webhooks/1', 'POST webhooks']);
  });
  it('takes only its own out when disconnected, then forgets the keys', async () => {
    rpc.mockImplementation(async (fn: string) => (fn === 'crm_shop_bundle' ? { ...shop, active: false } : 0));
    serve((_u, m) => [200, m === 'GET' ? [{ id: 2, status: 'active', topic: 'order.updated', delivery_url: ours }, { id: 3, status: 'active', topic: 'order.updated', delivery_url: 'https://other.app/hook' }] : {}]);
    await handleSyncCrmShop({ id: 1, payload: { shop_id: 's1' } } as never);
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.url.pathname.split('/').pop())).toEqual(['2']);
    expect(rpc.mock.calls.at(-1)?.[0]).toBe('crm_shop_forget');
  });
  it('writes down why a look failed', async () => {
    rpc.mockImplementation(async (fn: string) => (fn === 'crm_shop_bundle' ? shop : 0));
    serve(() => [401, {}]);
    await handleSyncCrmShop({ id: 1, payload: { shop_id: 's1' } } as never);
    expect(rpc).toHaveBeenLastCalledWith('crm_shop_done', { p_shop: 's1', p_error: 'key', p_full: false, p_hooks: true });
  });
});

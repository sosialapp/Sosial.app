import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  login: null as Record<string, any> | null,
  notes: [] as Record<string, any>[],
  saved: [] as any[][],
  kept: true,
  shopCall: vi.fn(),
}));
vi.mock('./logger', () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn() }));
vi.mock('./env', () => ({ env: () => 'x', required: () => 'x' }));
vi.mock('./db', () => ({
  rest: vi.fn(async (_p: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'PATCH') return void m.notes.push(JSON.parse(init.body!));
    return m.login ? [m.login] : [];
  }),
  callRpc: vi.fn(async (_fn: string, a: any) => (m.kept && m.saved.push(a.p_rows), m.kept)),
}));
vi.mock('./tiktokShop', async (orig) => ({ ...(await orig<object>()), shopCall: m.shopCall }));

import { ShopNoAnswer, ShopPostError, ShopRefused } from './tiktokShop';
import { handleSyncShopOrders, readShopOrders, shopMoney, shopOrderState } from './tiktokShopOrders';

const sku = (over = {}) => ({
  product_id: 'p1', product_name: 'Mug', content_type: 'VIDEO', content_id: 'v1', quantity: 2,
  refunded_quantity: 0, returned_quantity: 0,
  estimated_commission: { amount: 'RM1.98', currency: 'MYR' }, actual_commission: { amount: 'RM1.90', currency: 'MYR' }, ...over,
});
const order = (id: string, over = {}, ...skus: object[]) => ({ id, create_time: 1_766_500_000, status: 'To-SETTLE', skus: skus.length ? skus : [sku()], ...over });
const run = () => handleSyncShopOrders({ payload: { channel_id: 'c1' } } as any);
const note = () => Object.assign({}, ...m.notes);

beforeEach(() => {
  m.login = { access_token_secret_id: 's1', orders_full_at: null };
  m.notes = [];
  m.saved = [];
  m.kept = true;
  m.shopCall.mockReset().mockResolvedValue({ orders: [] });
});

describe('money and status as TikTok writes them', () => {
  it.each([
    ['Rp1.900', 1900], ['Rp1.234.567', 1234567], ['Rp.9.900', 9900], ['RM9.90', 9.9], ['US$1,234.50', 1234.5], ['1.234,50 €', 1234.5],
    ['100', 100], ['0.125', 0.125], ['0', 0], ['-RM5.00', -5], ['1 234,5', 1234.5], ['12.000₫', 12000], ['฿1,200', 1200],
  ])('%s', (raw, want) => expect(shopMoney(raw)).toBe(want));
  it('keeps a missing amount apart from zero', () => {
    expect(shopMoney(undefined)).toBeNull();
    expect(shopMoney('RM')).toBeNull();
  });
  it('reads every status spelling', () => {
    expect(['AWAITING PAYMENT', 'AWAITING_PAYMENT', 'To-SETTLE', 'TO_SETTLE', 'UNSPECIFIED', 'SETTLED', 'REFUNDED'].map(shopOrderState))
      .toEqual(['unpaid', 'unpaid', 'pending', 'pending', 'pending', 'settled', 'refunded']);
  });
});

describe('orders', () => {
  it('counts a returned and refunded item once, and all of a refunded order', () => {
    const rows = readShopOrders({
      orders: [
        order('o1', {}, sku({ refunded_quantity: 1, returned_quantity: 1 }), sku({ content_type: 'LIVE', content_id: 'l1' })),
        order('o2', { status: 'REFUNDED' }),
        { id: '', skus: [sku()] },
      ],
    });
    expect(rows.map((r) => [r.order_id, r.line, r.content_id, r.returned, r.state])).toEqual([
      ['o1', 0, 'v1', 1, 'pending'], ['o1', 1, 'l1', 0, 'pending'], ['o2', 0, 'v1', 2, 'refunded'],
    ]);
    expect(rows[0]).toMatchObject({ expected: 1.98, earned: 1.9, currency: 'MYR' });
  });

  it('reads the whole history first, then follows the pages', async () => {
    m.shopCall.mockResolvedValueOnce({ orders: [order('o1')], next_page_token: 'n' }).mockResolvedValueOnce({ orders: [order('o2')] });
    await run();
    expect(m.shopCall.mock.calls.map((c) => [c[1].query, c[1].json])).toEqual([
      [{ page_size: '100' }, {}], [{ page_size: '100', page_token: 'n' }, {}],
    ]);
    expect(m.saved.flat().map((r) => r.order_id)).toEqual(['o1', 'o2']);
    expect(note()).toMatchObject({ orders_error: null, orders_partial: false });
    expect(note().orders_full_at).toBe(note().orders_synced_at);
  });

  it('rereads 30 days hourly and 120 days once a day', async () => {
    const from = async (hoursAgo: number) => {
      m.shopCall.mockClear();
      m.login!.orders_full_at = new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
      await run();
      return Math.round((Date.now() / 1000 - m.shopCall.mock.calls[0][1].json.create_time_ge) / 86400);
    };
    expect(await from(2)).toBe(30);
    expect(await from(25)).toBe(120);
  });

  it('stops when the person connected again meanwhile', async () => {
    m.kept = false;
    m.shopCall.mockResolvedValue({ orders: [order('o1')], next_page_token: 'n' });
    await run();
    expect(m.shopCall).toHaveBeenCalledTimes(1);
    expect(note().orders_synced_at).toBeUndefined();
  });

  it('notes a refusal or an ended login instead of retrying', async () => {
    m.shopCall.mockRejectedValue(new ShopRefused(105005, 'no scope'));
    await run();
    expect(note().orders_error).toBe('refused');
    m.shopCall.mockRejectedValue(new ShopPostError('ran out'));
    await run();
    expect(note().orders_error).toBe('reconnect');
  });

  it('lets the queue retry when TikTok does not answer', async () => {
    m.shopCall.mockRejectedValue(new ShopNoAnswer('x'));
    await expect(run()).rejects.toThrow();
    m.shopCall.mockRejectedValue(new ShopRefused(36009003, 'internal'));
    await expect(run()).rejects.toThrow();
    expect(note().orders_error).toBeUndefined();
  });

  it('does nothing for a channel that was disconnected', async () => {
    m.login = null;
    await run();
    expect(m.shopCall).not.toHaveBeenCalled();
  });
});

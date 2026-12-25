import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  open: true,
  team: true,
  sellers: [] as unknown[],
  calls: [] as { seller: string; path: string; q: Record<string, string> }[],
  answer: (() => ({})) as (path: string, q: Record<string, string>, seller: string) => unknown,
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({}) }));
vi.mock('@/lib/tiktokShopServer', () => {
  class ShopError extends Error {
    constructor(readonly code: string, detail: string) {
      super(detail);
    }
  }
  return {
    ShopError,
    shopOpenTo: async () => m.open,
    shopTeam: async (_: unknown, id: string | null) => (m.team ? id : null),
    visibleSellerRows: async () => m.sellers,
    sellerGetFor: async (seller: string, path: string, q: Record<string, string>) => {
      m.calls.push({ seller, path, q });
      return m.answer(path, q, seller);
    },
  };
});

import { GET } from '../app/api/tiktok-shop/seller/stats/route';
import { ShopError } from '@/lib/tiktokShopServer';
import { mergeVideos, readOverview, readShops, readVideoBatch, readVideoList, shopDates, shopToday, splitDates } from './tiktokShopSeller';

const rm = (amount: string) => ({ amount, currency: 'MYR' });

describe('dates', () => {
  it('uses the shop\'s own day', () => {
    const t = Date.parse('2026-12-23T17:00:00Z');
    expect([shopToday('MY', t), shopToday('US', t), shopToday('??', t)]).toEqual(['2026-12-24', '2026-12-23', '2026-12-23']);
  });
  it('keeps finished days of the last 180 and says when it cut', () => {
    expect(shopDates('2026-12-01', '2026-12-24', '2026-12-24')).toEqual({ start: '2026-12-01', end: '2026-12-24', cut: false });
    expect(shopDates('2026-12-01', '2026-12-10', '2026-12-24')).toEqual({ start: '2026-12-01', end: '2026-12-11', cut: false });
    expect(shopDates('1970-01-01', '2026-12-24', '2026-12-24')).toEqual({ start: '2026-06-28', end: '2026-12-24', cut: true });
    expect(shopDates('2026-12-24', '2026-12-24', '2026-12-24')).toBeNull();
    expect(shopDates('2025-01-01', '2025-02-01', '2026-12-24')).toBeNull();
  });
  it('splits without gaps or overlaps', () => {
    expect(splitDates({ start: '2026-10-01', end: '2026-12-05' }, 30)).toEqual([
      { start: '2026-10-01', end: '2026-10-31' },
      { start: '2026-10-31', end: '2026-11-30' },
      { start: '2026-11-30', end: '2026-12-05' },
    ]);
    expect(splitDates({ start: '2026-10-01', end: '2026-10-31' }, 30)).toHaveLength(1);
  });
});

describe('answers', () => {
  it('keeps shops that can be asked about', () => {
    expect(readShops({ shops: [{ id: '1', name: 'A', region: 'MY', cipher: 'x' }, { id: '2', name: 'B' }] })).toEqual([{ id: '1', name: 'A', region: 'MY', cipher: 'x' }]);
    expect(readShops(null)).toEqual([]);
  });
  it('does not turn a missing number into zero', () => {
    expect(readOverview({ performance: { intervals: [{ start_date: 'x' }] } })).toMatchObject({ clicks: null, sales: null });
    expect(readOverview({ performance: { intervals: [{ product_clicks: 0, video_attributed_gmv: rm('0.00') }] } })).toMatchObject({ clicks: 0, sales: 0, currency: 'MYR' });
    expect(readOverview({})).toBeNull();
  });
  it('adds one video over several parts, in whole cents, best seller first', () => {
    const part = (id: string, clicks: number, gmv: string) => ({ id, title: id, username: '@u', product_clicks: clicks, items_sold: 1, sku_orders: 1, views: 10, attributed_gmv: rm(gmv) });
    const out = mergeVideos([
      ...readVideoList({ videos: [part('a', 1, '0.10'), part('b', 9, '0')] }),
      ...readVideoList({ videos: [part('a', 2, '0.20'), part('c', 5, '0')] }),
    ]);
    expect(out.map((v) => v.id)).toEqual(['a', 'b', 'c']);
    expect(out[0]).toMatchObject({ clicks: 3, items: 2, sales: 0.3, username: 'u' });
  });
  it('leaves out videos that are not this shop\'s', () => {
    const ok = { video_id: '1', video: { title: 'T' }, performance: { intervals: [{ traffic: { views: 5 }, sales: { overall: { product_clicks: 2, items_sold: 1, gmv: rm('9.90') } } }] } };
    expect(readVideoBatch({ videos: [ok, { video_id: '2', error: { code: 'VIDEO_NOT_FOUND' } }] })).toEqual([
      { id: '1', title: 'T', username: '', views: 5, clicks: 2, orders: null, items: 1, sales: 9.9, currency: 'MYR' },
    ]);
  });
});

describe('stats route', () => {
  const shop = (id: string) => ({ id, name: id, region: 'MY', cipher: `cipher-${id}` });
  const get = async (qs: string) => {
    const r = await GET(new Request(`https://social.example.com/api/tiktok-shop/seller/stats?workspace_id=w&${qs}`));
    return { status: r.status, text: await r.text() };
  };
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse('2026-12-24T04:00:00Z'), toFake: ['Date'] });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    Object.assign(m, { open: true, team: true, calls: [], sellers: [{ id: 'S1', shops: [shop('1')] }, { id: 'S2', shops: [shop('2')] }], answer: () => ({}) });
  });

  it('answers testers of that team only, and only for its shops', async () => {
    m.team = false;
    expect((await get('shop=1&from=2026-12-01&to=2026-12-10')).status).toBe(404);
    Object.assign(m, { team: true, open: false });
    expect((await get('shop=1&from=2026-12-01&to=2026-12-10')).status).toBe(404);
    m.open = true;
    expect((await get('shop=9&from=2026-12-01&to=2026-12-10')).status).toBe(404);
    expect((await get('shop=1&from=x&to=2026-12-10')).status).toBe(404);
    expect(m.calls).toHaveLength(0);
  });
  it('asks within TikTok\'s limits and never sends the cipher to the browser', async () => {
    m.answer = (p) =>
      p.includes('overview')
        ? { latest_available_date: '2026-12-22', performance: { intervals: [{ product_clicks: 2, video_attributed_gmv: rm('5.00') }] } }
        : { videos: [{ id: '8', product_clicks: 1, attributed_gmv: rm('1.00') }] };
    const r = await get('shop=2&from=1970-01-01&to=2026-12-24');
    expect(JSON.parse(r.text)).toMatchObject({ totals: { clicks: 6, sales: 15 }, videos: [{ id: '8', clicks: 6 }], countedTo: '2026-12-22', cut: true });
    expect(r.text).not.toContain('cipher');
    expect(new Set(m.calls.map((c) => c.seller))).toEqual(new Set(['S2']));
    for (const c of m.calls) {
      const days = (Date.parse(c.q.end_date_lt) - Date.parse(c.q.start_date_ge)) / 86_400_000;
      expect(days).toBeLessThanOrEqual(c.path.includes('overview') ? 60 : 30);
      expect(c.q.shop_cipher).toBe('cipher-2');
    }
  });
  it('finds the shop behind a video even when another shop fails', async () => {
    const hit = { videos: [{ video_id: '5', performance: { intervals: [{ sales: { overall: { product_clicks: 1 } } }] } }] };
    m.answer = (_, __, seller) => {
      if (seller === 'S1') throw new ShopError('failed', 'down');
      return hit;
    };
    expect(JSON.parse((await get('videos=5,abc')).text).totals.clicks).toBe(3);
    m.answer = () => {
      throw new ShopError('reconnect', 'x');
    };
    const bad = await get('videos=5');
    expect([bad.status, JSON.parse(bad.text).error]).toEqual([502, 'reconnect']);
    m.answer = () => ({ videos: [{ video_id: '5', error: { code: 'VIDEO_NOT_FOUND' } }] });
    expect(JSON.parse((await get('videos=5')).text).totals).toBeNull();
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ open: true, mine: [] as string[], usable: null as string[] | null, asked: [] as string[], rpc: vi.fn(), logins: [] as unknown[] }));
vi.mock('server-only', () => ({}));
vi.mock('./tiktokShopServer', () => ({ shopOpenTo: async () => m.open }));
vi.mock('./supabase/server', () => ({
  createClient: async () => ({
    rpc: async () => ({ data: m.usable ?? m.mine, error: null }),
    from: () => ({
      select: () => ({
        in: (_k: string, ids: string[]) => ({
          neq: async () => ((m.asked = ids), { data: ids.filter((i) => m.mine.includes(i)).map((id) => ({ id })), error: null }),
        }),
      }),
    }),
  }),
}));
vi.mock('./supabase/admin', () => ({
  supabaseAdmin: () => ({ rpc: m.rpc, from: () => ({ select: () => ({ in: async () => ({ data: m.logins, error: null }) }) }) }),
}));

import { GET } from '../app/api/tiktok-shop/sales/route';
import { moneyLabel, salesUrl } from './tiktokShopSales';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const get = async (path: string) => (await GET(new Request(`https://x.test${path}`))).json();

beforeEach(() => {
  m.open = true;
  m.mine = [A];
  m.usable = null;
  m.logins = [{ channel_id: A, username: 'me', orders_synced_at: null, orders_error: null, orders_partial: false }];
  m.rpc.mockReset().mockResolvedValue({
    data: [
      { is_total: true, currency: 'MYR', orders: 2, items: 3, returned: 1, expected: '1.98', earned: 4.5 },
      { is_total: false, channel_id: A, content_type: 'VIDEO', content_id: '77', currency: 'MYR', orders: 2, items: 3, returned: 1, expected: 1.98, earned: 4.5 },
    ],
    error: null,
  });
});

describe('TikTok Shop sales', () => {
  it('reads only channels the person can see, in the dates asked', async () => {
    const r = await get(salesUrl({ channels: [A, B], from: 0, to: 1000 }));
    expect(m.asked).toEqual([A, B]);
    expect(m.rpc).toHaveBeenCalledWith('tiktok_shop_sales', {
      p_channels: [A], p_from: '1970-01-01T00:00:00.000Z', p_to: '1970-01-01T00:00:01.000Z', p_videos: null,
    });
    expect(r.totals).toEqual([{ currency: 'MYR', orders: 2, items: 3, returned: 1, expected: 1.98, earned: 4.5 }]);
    expect(r.content[0]).toMatchObject({ channelId: A, type: 'VIDEO', videoId: '77' });
    expect(r.logins[0]).toEqual({ channelId: A, username: 'me', syncedAt: null, problem: null, partial: false });
  });

  it('a bad video filter never widens to every video', async () => {
    await get(`/s?channels=${A}&videos=abc`);
    expect(m.rpc.mock.calls[0][1].p_videos).toEqual([]);
  });

  it('gives nothing to people outside the test, or to another team', async () => {
    m.open = false;
    expect(await get(salesUrl({ channels: [A] }))).toEqual({ logins: [], totals: [], content: [] });
    m.open = true;
    m.mine = [];
    expect(await get(salesUrl({ channels: [A] }))).toEqual({ logins: [], totals: [], content: [] });
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('leaves out a channel the teammate does not have (p345)', async () => {
    m.mine = [A, B];
    m.usable = [B];
    await get(salesUrl({ channels: [A, B] }));
    expect(m.rpc.mock.calls[0][1].p_channels).toEqual([B]);
    m.usable = [];
    expect(await get(salesUrl({ channels: [A, B] }))).toEqual({ logins: [], totals: [], content: [] });
  });

  it('says so when the numbers could not be read', async () => {
    m.rpc.mockResolvedValue({ data: null, error: { message: 'down' } });
    expect((await GET(new Request(`https://x.test/s?channels=${A}`))).status).toBe(500);
  });

  it('shows money in its own currency', () => {
    expect(moneyLabel(1900, 'IDR', 'en')).toMatch(/1,900/);
    expect(moneyLabel(4.5, '', 'en')).toBe('4.50');
  });
});

import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/billing/freePlan', () => ({ getFreePlan: async () => ({ active: false }) }));

import { fetchAnalyticsScope, postsOn } from './posts';

/** p345: numbers follow the channels a teammate has in Team. */
const CHANNELS = [
  { id: 'ch1', provider: 'facebook', handle: 'mine', display_name: 'Mine', status: 'connected' },
  { id: 'ch2', provider: 'telegram', handle: 'theirs', display_name: 'Theirs', status: 'connected' },
];
const POSTS = [
  { id: 'a', post_targets: [{ channel_id: 'ch1' }, { channel_id: 'ch2' }] },
  { id: 'b', post_targets: [{ channel_id: 'ch2' }] },
];

function db(limit: string[] | null, channels = CHANNELS) {
  const rows: Record<string, Record<string, unknown>[]> = {
    connected_channels: channels,
    posts: POSTS,
    channel_stats: [{ channel_id: 'ch1', followers: 10 }, { channel_id: 'ch2', followers: 777 }],
  };
  const from = (table: string) => {
    let data = rows[table] ?? [];
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'neq', 'gte', 'is', 'order', 'limit', 'insert']) q[m] = () => q;
    q.eq = (c: string, v: unknown) => { if (c === 'id') data = data.filter((r) => r.id === v); return q; };
    q.in = (c: string, v: unknown[]) => { if (c in (data[0] ?? {})) data = data.filter((r) => v.includes(r[c])); return q; };
    q.maybeSingle = async () => ({ data: data[0] ?? null, error: null });
    q.then = (res: (v: unknown) => unknown) => res({ data, error: null });
    return q;
  };
  const rpc = async (name: string) => ({
    data: name === 'member_channel_limit' ? limit : name === 'my_channel_ids' ? (limit ?? CHANNELS.map((c) => c.id)) : null,
    error: null,
  });
  return { from, rpc } as never;
}

async function analytics(limit: string[] | null, args: Record<string, unknown> = {}, channels = CHANNELS) {
  const { createMcpTools } = await import('./mcp/tools');
  const admin = db(limit, channels);
  const tools = createMcpTools({
    sb: admin, admin, workspaceId: 'w', userId: 'u', keyId: 'k', role: 'member', postingMode: 'auto', origin: 'https://example.test',
  } as never) as unknown as Record<string, { run: (a: unknown) => Promise<unknown> }>;
  return JSON.stringify(await tools.get_analytics.run(args));
}

describe('analytics for a limited teammate', () => {
  beforeAll(async () => { await import('./mcp/tools'); }, 60_000);

  it('get_analytics covers their channels only', async () => {
    const mine = await analytics(['ch1']);
    expect(mine).toContain('Mine');
    expect(mine).not.toMatch(/Theirs|777/);
    expect(await analytics(null)).toMatch(/777/);
  });

  it('get_analytics keeps YouTube on its own, without a rate or score', async () => {
    const text = await analytics(null, {}, [CHANNELS[0], { ...CHANNELS[1], provider: 'youtube' }]);
    const { result } = { result: JSON.parse(text) };
    const body = result.data ?? result;
    expect(body.channels.map((c: { provider: string }) => c.provider)).toEqual(['facebook']);
    expect(body.youtube).toMatchObject([{ name: 'Theirs', subscribers: 777, videos: 0 }]);
    expect(JSON.stringify(body.youtube)).not.toMatch(/interactions|engagement/);
  });

  it('get_analytics refuses another channel and someone with none', async () => {
    expect(await analytics(['ch1'], { channel_id: 'ch2' })).toContain('forbidden');
    expect(await analytics([])).not.toMatch(/Mine|Theirs|777/);
  });

  it('latest posts of another channel are refused', async () => {
    const { listChannelPosts } = await import('./inboxApi');
    expect(await listChannelPosts(db(null), 'w', 'ch2', 50, ['ch1'])).toMatchObject({ ok: false, code: 'forbidden' });
    expect(await listChannelPosts(db(null), 'w', 'ch2', 50, null)).toMatchObject({ ok: true });
  });

  it('shops are shown only to people with every channel', async () => {
    const { visibleSellerRows } = await import('./tiktokShopServer');
    const sb = (r: unknown) => ({ rpc: async () => r }) as never;
    expect(await visibleSellerRows(sb({ data: false, error: null }), 'w')).toEqual([]);
    await expect(visibleSellerRows(sb({ data: null, error: { message: 'x' } }), 'w')).rejects.toThrow();
  });

  it('the page gets their channels and posts, others get everything', async () => {
    const mine = await fetchAnalyticsScope(db(['ch1']), 'w', 'member');
    expect(mine.channels.map((c) => c.id)).toEqual(['ch1']);
    expect(mine.posts).toEqual([{ id: 'a', post_targets: [{ channel_id: 'ch1' }] }]);
    const all = await fetchAnalyticsScope(db(null), 'w', 'owner');
    expect([all.channels.length, all.posts.length]).toEqual([2, 2]);
    expect(postsOn(POSTS, new Set(['ch2'])).length).toBe(2);
  });
});

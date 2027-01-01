import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const made = vi.hoisted(() => ({ posts: [] as Record<string, unknown>[], channels: [] as Record<string, unknown>[] }));
vi.mock('@/lib/posts', async (orig) => ({
  ...(await orig<typeof import('@/lib/posts')>()),
  fetchLiveChannels: async () => made.channels,
  createPost: async (_sb: unknown, args: Record<string, unknown>) => {
    made.posts.push(args);
    return 'post1';
  },
}));
const update = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock('@/lib/postActions', async (orig) => ({
  ...(await orig<typeof import('@/lib/postActions')>()),
  updatePostAction: async (...a: unknown[]) => {
    update.calls.push(a[3]);
    return { ok: true, data: { post_id: 'p', updated: true } };
  },
}));

const CH = '11111111-1111-4111-8111-111111111111';
const VID = '22222222-2222-4222-8222-222222222222';

async function tools() {
  const q: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'in', 'is', 'order', 'limit', 'gt', 'insert', 'upsert']) q[m] = () => q;
  q.maybeSingle = async () => ({ data: null, error: null });
  q.then = (r: (v: unknown) => unknown) => r({ data: [{ id: VID, kind: 'video', duration_ms: 5_000 }], error: null, count: 0 });
  const admin = { from: () => q, rpc: async () => ({ data: null, error: null }) } as never;
  const { createMcpTools } = await import('./tools');
  return createMcpTools({ sb: admin, admin, workspaceId: 'w', userId: 'u', keyId: 'k', role: 'owner', postingMode: 'auto', origin: 'https://example.test' } as never);
}
const create = async (tiktok_cover: unknown, provider = 'tiktok_business') => {
  made.channels = [{ id: CH, provider, status: 'connected', metadata: {} }];
  const t = await tools();
  return JSON.stringify(await t.create_post.run({ content: 'Hi', channel_ids: [CH], media_ids: [VID], tiktok_cover } as never));
};

describe('tiktok_cover in the MCP tools', () => {
  beforeAll(async () => { await import('./tools'); }, 60_000);
  beforeEach(() => { made.posts.length = 0; update.calls.length = 0; });

  it('saves the cover on the TikTok channel of a new post', async () => {
    expect(await create({ at_ms: 1500 })).toContain('post1');
    expect(made.posts[0].targetOptions).toEqual({ tiktok_business: { ttCoverMs: 1500 } });
  });
  it('adds nothing when no cover was asked for', async () => {
    await create(undefined);
    expect(made.posts[0]).not.toHaveProperty('targetOptions');
  });
  it.each([
    ['a time past the end', { at_ms: 5_000 }, 'tiktok_business', '5000 ms long'],
    ['a picture on a regular connection', { image_url: 'https://x.test/c.jpg' }, 'tiktok', 'tiktok_business'],
    ['a post without TikTok', { at_ms: 1 }, 'youtube', 'needs a TikTok channel'],
    ['two covers at once', { at_ms: 1, photo_index: 0 }, 'tiktok', 'exactly one'],
  ])('refuses %s and creates no post', async (_n, cover, provider, message) => {
    expect(await create(cover, provider)).toContain(message);
    expect(made.posts).toHaveLength(0);
  });
  it('checks the shape before anything runs', async () => {
    const { create_post, update_post } = await tools();
    const base = { content: 'x', channel_ids: [CH] };
    expect(create_post.shape.safeParse({ ...base, tiktok_cover: { at_ms: 1500 } }).success).toBe(true);
    for (const bad of [{ at_ms: '1500' }, { at_ms: -1 }, { photo_index: 35 }, { frame: 1 }, null]) {
      expect(create_post.shape.safeParse({ ...base, tiktok_cover: bad }).success, JSON.stringify(bad)).toBe(false);
    }
    expect(update_post.shape.safeParse({ post_id: CH, tiktok_cover: null }).success).toBe(true);
  });
  it('changes and clears it on a saved post', async () => {
    const { update_post } = await tools();
    await update_post.run({ post_id: CH, tiktok_cover: { at_ms: 900 } } as never);
    await update_post.run({ post_id: CH, tiktok_cover: null } as never);
    expect(update.calls).toMatchObject([{ tiktok_cover: { at_ms: 900 } }, { tiktok_cover: null }]);
  });
});

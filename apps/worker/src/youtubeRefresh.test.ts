import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: string[] = [];
let answer: (url: string) => unknown = () => ({});
let status = 'connected';

vi.mock('./db', () => ({
  rest: vi.fn(async (path: string, init?: { method?: string }) => {
    const p = decodeURIComponent(path);
    if (init?.method) { calls.push(`${init.method} ${p}`); return null; }
    if (p.includes('/comments?')) return [{ id: 'c1', external_id: 'live' }, { id: 'c2', external_id: 'gone' }];
    if (p.includes('/channel_posts?')) return [{ external_id: 'v1' }, { external_id: 'v2' }];
    if (p.includes('/comment_posts?')) return [{ external_id: 'v2' }];
    if (p.includes('/post_targets?')) return [{ id: 't2' }];
    return [];
  }),
}));
vi.mock('./rest', () => ({ restPatch: vi.fn(async (t: string, id: string, b: Record<string, unknown>) => { calls.push(`UPDATE ${t} ${id} ${b.body}`); }) }));
vi.mock('./logger', () => ({ info: vi.fn() }));
vi.mock('./stats', () => ({
  YT_API: 'yt', num: (v: unknown) => Number(v) || 0, accessToken: async () => 'tok',
  getChannel: async () => ({ c: { id: 'ch', provider: 'youtube', status }, t: {} }),
  jget: vi.fn(async (url: string) => answer(url)),
}));

import { handleYoutubeRefresh } from './youtubeRefresh';

const run = () => handleYoutubeRefresh({ payload: { channel_id: 'ch' } } as never);

describe('youtube_refresh', () => {
  beforeEach(() => { calls.length = 0; status = 'connected'; });

  it('updates what is still on YouTube and deletes what is gone', async () => {
    answer = (url) => url.includes('/videos?')
      ? { items: [{ id: 'v1', snippet: { title: 'New title' }, statistics: { viewCount: '0' } }] }
      : { items: [{ id: 'live', snippet: { textOriginal: 'Edited' } }] };
    await run();
    expect(calls).toContain('UPDATE comments c1 Edited');
    expect(calls).toContain('DELETE /rest/v1/comments?id=in.("c2")');
    expect(calls.some((c) => c.startsWith('PATCH /rest/v1/channel_posts') && c.includes('external_id=eq.v1'))).toBe(true);
    expect(calls).toContain('DELETE /rest/v1/channel_posts?channel_id=eq.ch&external_id=in.("v2")');
    expect(calls).toContain('DELETE /rest/v1/post_stats?post_target_id=in.("t2")');
    expect(calls.some((c) => c.startsWith('DELETE') && /v1"|c1"/.test(c))).toBe(false);
  });

  it('deletes nothing when YouTube refuses the read', async () => {
    answer = () => ({ error: { message: 'quota' } });
    await expect(run()).rejects.toThrow('quota');
    expect(calls).toEqual([]);
  });

  it('leaves a disconnected channel to the clean-up', async () => {
    status = 'revoked';
    await run();
    expect(calls).toEqual([]);
  });
});

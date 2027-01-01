import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

const team = vi.hoisted(() => ({ member: false }));
const held = vi.hoisted(() => ({ calls: 0 }));
vi.mock('@/lib/posts', () => ({
  assertTikTokTargetsReady: vi.fn(async () => {}),
  reschedulePost: vi.fn(async () => {}),
  deletePost: vi.fn(async () => {}),
  friendlyLimit: (m: string) => m,
  openApproval: vi.fn(async () => void (held.calls += 1)),
}));
vi.mock('@/lib/postApproval', () => ({ needsApproval: async (_a: unknown, _w: string, u?: string | null) => !!u && team.member }));

import { getPostDetail, updatePostAction } from './postActions';
import {
  coverOf, coverOptions, coverSettings, inSettingNames, parseCoverSettings, parseTiktokCover, tiktokCoverProblem, withCover,
} from './tiktokCover';

const PIC = 'https://cdn.example.com/cover.jpg';
const video = (duration_ms: number | null = 10_000) => [{ kind: 'video', duration_ms }];
const photos = (n: number) => Array.from({ length: n }, () => ({ kind: 'image' }));
const regular = [{ provider: 'tiktok' }];
const business = [{ provider: 'tiktok_business' }];

describe('reading tiktok_cover', () => {
  it('takes exactly one well-formed choice', () => {
    expect(parseTiktokCover({ at_ms: 0 })).toEqual({ cover: { at_ms: 0 } });
    expect(parseTiktokCover({ image_url: PIC })).toEqual({ cover: { image_url: PIC } });
    expect(parseTiktokCover({ photo_index: 2 })).toEqual({ cover: { photo_index: 2 } });
    expect(parseTiktokCover(null)).toEqual({ cover: null });
  });
  it.each([
    ['a string', '1500'], ['a list', [1500]], ['nothing', {}], ['two at once', { at_ms: 1, photo_index: 0 }], ['an unknown field', { frame: 3 }],
    ['text as time', { at_ms: '1500' }], ['a negative time', { at_ms: -1 }], ['half a millisecond', { at_ms: 1.5 }], ['over an hour', { at_ms: 3_600_001 }],
    ['photo 36', { photo_index: 35 }], ['a file link', { image_url: 'file:///etc/passwd' }], ['no link', { image_url: 'cover.jpg' }],
  ])('refuses %s', (_name, raw) => {
    expect(parseTiktokCover(raw)).toHaveProperty('error');
  });
});

describe('does the cover fit the post', () => {
  it('needs a TikTok channel', () => {
    expect(tiktokCoverProblem({ at_ms: 1 }, [{ provider: 'youtube' }], video())).toMatch(/needs a TikTok channel/);
    expect(tiktokCoverProblem(null, [], video())).toMatch(/needs a TikTok channel/);
    expect(tiktokCoverProblem(null, regular, video())).toBeNull();
  });
  it('keeps the time inside the video when its length is known', () => {
    expect(tiktokCoverProblem({ at_ms: 9_999 }, regular, video())).toBeNull();
    expect(tiktokCoverProblem({ at_ms: 10_000 }, regular, video())).toMatch(/10000 ms long/);
    expect(tiktokCoverProblem({ at_ms: 99_000 }, regular, video(null))).toBeNull();
    expect(tiktokCoverProblem({ at_ms: 1 }, regular, photos(2))).toMatch(/need a video.*photo_index/);
  });
  it('takes an own picture on Business connections only', () => {
    expect(tiktokCoverProblem({ image_url: PIC }, business, video())).toBeNull();
    expect(tiktokCoverProblem({ image_url: PIC }, regular, video())).toMatch(/only on tiktok_business/);
    expect(tiktokCoverProblem({ image_url: PIC }, [...business, ...regular], video())).toMatch(/only on tiktok_business/);
    expect(tiktokCoverProblem({ image_url: PIC }, [{ provider: 'tiktok_business', options: { ttShop: {} } }], video())).toMatch(/shop link/);
  });
  it('counts the photos', () => {
    expect(tiktokCoverProblem({ photo_index: 1 }, regular, photos(2))).toBeNull();
    expect(tiktokCoverProblem({ photo_index: 2 }, regular, photos(2))).toMatch(/has 2 photos/);
    expect(tiktokCoverProblem({ photo_index: 0 }, regular, video())).toMatch(/for photo posts/);
  });
});

describe('saved options', () => {
  it('swaps the cover and keeps every other choice', () => {
    const saved = { ttPrivacy: 'SELF_ONLY', ttCoverMs: 5, ttCoverPath: 'a.jpg' };
    expect(withCover(saved, { image_url: PIC })).toEqual({ ttPrivacy: 'SELF_ONLY', ttCoverUrl: PIC });
    expect(withCover(saved, null)).toEqual({ ttPrivacy: 'SELF_ONLY' });
    expect(saved.ttCoverMs).toBe(5);
  });
  it('reads back what was sent, in both spellings', () => {
    for (const c of [{ at_ms: 0 }, { image_url: PIC }, { photo_index: 3 }]) expect(coverOf(coverOptions(c))).toEqual(c);
    expect(coverOf({ ttPrivacy: 'SELF_ONLY' })).toBeNull();
    expect(coverOf({ ttCoverPath: 'secret/path.jpg', ttCoverMs: 4 })).toEqual({ uploaded_image: true });
    expect(coverSettings({ ttCoverMs: 1500 })).toEqual({ video_cover_timestamp_ms: 1500 });
    expect(coverSettings({})).toBeNull();
  });
});

describe('tiktokSettings on a saved post', () => {
  it('changes the cover only', () => {
    expect(parseCoverSettings({ video_cover_timestamp_ms: 4200 })).toEqual({ cover: { at_ms: 4200 } });
    expect(parseCoverSettings({ videoCoverImageUrl: PIC })).toEqual({ cover: { image_url: PIC } });
    expect(parseCoverSettings({ photo_cover_index: null })).toEqual({ cover: null });
    expect(parseCoverSettings({ privacy_level: 'SELF_ONLY' })).toHaveProperty('error');
    expect(parseCoverSettings({ video_cover_timestamp_ms: 1, photo_cover_index: 1 })).toHaveProperty('error');
    expect(parseCoverSettings(null)).toHaveProperty('error');
  });
  it('names the fields the developer sent', () => {
    const r = parseCoverSettings({ video_cover_timestamp_ms: -1 });
    expect('error' in r && r.error).toMatch(/^`tiktokSettings\.video_cover_timestamp_ms`/);
    expect(inSettingNames(tiktokCoverProblem({ image_url: PIC }, regular, video())!)).toMatch(/Use video_cover_timestamp_ms/);
  });
});

/** One post, its channels and files; records what is written. */
function fakeAdmin(status: string, targets: Record<string, unknown>[], media = video()) {
  const updates: { table: string; patch: Record<string, unknown>; id?: string }[] = [];
  const post = { id: 'p1', body: 'Hi', chain_id: null, status, scheduled_at: null, timezone: null };
  const rows: Record<string, unknown> = {
    posts: post,
    post_targets: targets.map((t, i) => ({ id: `t${i}`, caption: null, status: 'queued', ...t })),
    post_media: media.map((m, position) => ({ position, media_assets: m })),
  };
  const admin = {
    from(table: string) {
      const q = {
        select: () => q, eq: () => q, in: () => q, order: () => q,
        maybeSingle: async () => ({ data: table === 'posts' ? { ...post, post_targets: rows.post_targets } : null, error: null }),
        then: (r: (v: unknown) => void) => r({ data: rows[table], error: null }),
        update(patch: Record<string, unknown>) {
          const row: (typeof updates)[number] = { table, patch };
          updates.push(row);
          const u = { eq: (k: string, v: string) => ((k === 'id' ? (row.id = v) : 0), u), in: () => u, then: (r: (v: { error: null }) => void) => r({ error: null }) };
          return u;
        },
      };
      return q;
    },
  } as unknown as SupabaseClient;
  return { admin, updates };
}

describe('changing the cover of a saved post', () => {
  it('writes it on the TikTok channels only and keeps their other options', async () => {
    const { admin, updates } = fakeAdmin('queued', [
      { provider: 'tiktok', options: { ttPrivacy: 'SELF_ONLY', ttCoverMs: 100 } },
      { provider: 'youtube', options: { ytTitle: 'x' } },
      { provider: 'tiktok_business', options: null },
      { provider: 'tiktok', options: {}, status: 'sent' },
    ]);
    expect(await updatePostAction(admin, 'w1', 'p1', { tiktok_cover: { at_ms: 4200 } })).toMatchObject({ ok: true });
    expect(updates).toEqual([
      { table: 'post_targets', id: 't0', patch: { options: { ttPrivacy: 'SELF_ONLY', ttCoverMs: 4200 } } },
      { table: 'post_targets', id: 't2', patch: { options: { ttCoverMs: 4200 } } },
    ]);
  });
  it('clears it with null', async () => {
    const { admin, updates } = fakeAdmin('draft', [{ provider: 'tiktok', options: { ttCoverMs: 100, ttPrivacy: 'SELF_ONLY' }, status: 'pending' }]);
    expect((await updatePostAction(admin, 'w1', 'p1', { tiktok_cover: null })).ok).toBe(true);
    expect(updates[0].patch).toEqual({ options: { ttPrivacy: 'SELF_ONLY' } });
  });
  it.each([
    ['past the end', 'queued', { provider: 'tiktok' }, { at_ms: 20_000 }, /ms long/],
    ['a picture on a regular account', 'queued', { provider: 'tiktok' }, { image_url: PIC }, /tiktok_business/],
    ['no TikTok on the post', 'queued', { provider: 'x' }, { at_ms: 1 }, /needs a TikTok channel/],
    ['already on TikTok', 'failed', { provider: 'tiktok', status: 'sent' }, { at_ms: 1 }, /only be changed in the TikTok app/],
    ['a published post', 'sent', { provider: 'tiktok', status: 'sent' }, { at_ms: 1 }, /Cannot edit/],
  ])('refuses %s and writes nothing', async (_name, status, target, cover, message) => {
    const { admin, updates } = fakeAdmin(status, [target]);
    const r = await updatePostAction(admin, 'w1', 'p1', { content: 'new', tiktok_cover: cover });
    expect(r).toMatchObject({ ok: false, code: 'validation_failed', message: expect.stringMatching(message) });
    expect(updates).toHaveLength(0);
  });
  it('checks each channel against its own part of the files', async () => {
    const media = [{ kind: 'image', duration_ms: null }, { kind: 'video', duration_ms: 3_000 }];
    const { admin } = fakeAdmin('queued', [{ provider: 'tiktok', options: { mediaPositions: [1] } }], media);
    expect((await updatePostAction(admin, 'w1', 'p1', { tiktok_cover: { at_ms: 2_000 } })).ok).toBe(true);
    expect((await updatePostAction(admin, 'w1', 'p1', { tiktok_cover: { photo_index: 0 } })).ok).toBe(false);
  });
  it('sends a teammate’s change back to Approvals first', async () => {
    team.member = true;
    const { admin, updates } = fakeAdmin('queued', [{ provider: 'tiktok', options: {} }]);
    const r = await updatePostAction(admin, 'w1', 'p1', { tiktok_cover: { at_ms: 1 } }, 'u1');
    team.member = false;
    expect(r).toMatchObject({ ok: true, data: { status: 'waiting_for_approval' } });
    expect(held.calls).toBe(1);
    expect(updates.map((u) => Object.keys(u.patch)[0])).toEqual(['status', 'status', 'options']);
  });
  it('is part of reading a post, and nothing else from the options is', async () => {
    const { admin } = fakeAdmin('queued', [{ provider: 'tiktok', options: { ttCoverMs: 7, ttPrivacy: 'SELF_ONLY' } }, { provider: 'x', options: { secret: 1 } }]);
    const r = await getPostDetail(admin, 'w1', 'p1');
    const targets = (r.ok ? r.data.post_targets : []) as Record<string, unknown>[];
    expect(targets[0]).toMatchObject({ tiktok_cover: { at_ms: 7 } });
    expect(targets[1]).not.toHaveProperty('tiktok_cover');
    expect(JSON.stringify(targets)).not.toMatch(/SELF_ONLY|secret/);
  });
});

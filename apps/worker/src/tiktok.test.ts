import { describe, expect, it } from 'vitest';
import { optionsOf, ttChunkPlan } from './tiktok.js';

const saved = {
  privacy: 'PUBLIC_TO_EVERYONE',
  allowComment: true,
  allowDuet: false,
  allowStitch: true,
  brandOrganic: true,
  brandContent: false,
};

describe('optionsOf (TikTok post settings)', () => {
  it('uses the post’s own choices when it has an audience', () => {
    const o = optionsOf({ ttPrivacy: 'SELF_ONLY', ttDisableComment: true, ttDisableDuet: true, ttDisableStitch: true }, saved);
    expect(o.privacy).toBe('SELF_ONLY');
    expect(o.disableComment).toBe(true);
    expect(o.brandOrganic).toBe(false);
  });

  it('falls back to the account’s saved settings for automated posts', () => {
    const o = optionsOf({}, saved);
    expect(o).toEqual({
      privacy: 'PUBLIC_TO_EVERYONE',
      disableComment: false,
      disableDuet: true,
      disableStitch: false,
      brandOrganic: true,
      brandContent: false,
    });
  });

  it('still has no audience when nothing was saved', () => {
    expect(optionsOf(null, undefined).privacy).toBe('');
    expect(optionsOf({}, { privacy: '  ' }).privacy).toBe('');
  });
});

describe('ttChunkPlan (FILE_UPLOAD init)', () => {
  const MB = 1024 * 1024;
  it('sends small videos whole', () => {
    expect(ttChunkPlan(4_054_111)).toEqual({ chunkSize: 4_054_111, totalChunks: 1 });
    expect(ttChunkPlan(7_500_064)).toEqual({ chunkSize: 7_500_064, totalChunks: 1 });
  });
  it('sends 8-16 MB videos whole (one 8 MB chunk was refused as invalid)', () => {
    // The two sizes from the failed jobs on 2026-11-11.
    expect(ttChunkPlan(11_623_009)).toEqual({ chunkSize: 11_623_009, totalChunks: 1 });
    expect(ttChunkPlan(11_011_266)).toEqual({ chunkSize: 11_011_266, totalChunks: 1 });
    expect(ttChunkPlan(16 * MB - 1)).toEqual({ chunkSize: 16 * MB - 1, totalChunks: 1 });
  });
  it('chunks larger videos in 8 MB parts, remainder on the last', () => {
    expect(ttChunkPlan(21_627_835)).toEqual({ chunkSize: 8 * MB, totalChunks: 2 });
    const p = ttChunkPlan(1000 * MB + 123);
    expect(p.chunkSize).toBe(8 * MB);
    expect(p.totalChunks).toBe(125);
    // The last chunk (chunk + remainder) stays under TikTok's 128 MB cap.
    expect(1000 * MB + 123 - (p.totalChunks - 1) * p.chunkSize).toBeLessThan(128 * MB);
  });
});

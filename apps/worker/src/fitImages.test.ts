import { describe, expect, it } from 'vitest';
import { FIT_LADDER, imageCapFor, needsFit } from './fitImages';

const MB = 1024 * 1024;

describe('publish-time image fitting', () => {
  it('uses each network\u2019s image limit, 10 MB for the rest', () => {
    expect(imageCapFor('x')).toBe(5 * MB);
    expect(imageCapFor('instagram')).toBe(8 * MB);
    expect(imageCapFor('tiktok')).toBe(20 * MB);
    expect(imageCapFor('wordpress')).toBe(10 * MB);
  });

  it('only shrinks images that are over the limit', () => {
    expect(needsFit('x', 'image', 6 * MB)).toBe(true);
    expect(needsFit('x', 'image', 5 * MB)).toBe(false);
    expect(needsFit('x', 'video', 600 * MB)).toBe(false);
    expect(needsFit('x', 'image', null)).toBe(false);
    expect(needsFit('pinterest', 'image', 12 * MB)).toBe(false);
  });

  it('tries smaller sizes and lower quality in order', () => {
    for (let i = 1; i < FIT_LADDER.length; i++) {
      const a = FIT_LADDER[i - 1];
      const b = FIT_LADDER[i];
      expect(b.edge <= a.edge && b.quality <= a.quality).toBe(true);
    }
  });
});

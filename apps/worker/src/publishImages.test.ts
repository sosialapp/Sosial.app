// node --test via vitest: apps/worker/src/publishImages.test.ts
import { describe, expect, it } from 'vitest';
import { IG_MAX_RATIO, IG_MIN_RATIO, instagramStoryTarget, instagramTarget } from './publishImages';

describe('instagramStoryTarget', () => {
  it('caps a large 9:16 image at 1080x1920', () => {
    expect(instagramStoryTarget(2160, 3840)).toEqual({ width: 1080, height: 1920 });
  });

  it('leaves a normal story size untouched', () => {
    expect(instagramStoryTarget(1080, 1920)).toEqual({ width: 1080, height: 1920 });
  });

  it('preserves aspect ratio without cropping or enlarging', () => {
    expect(instagramStoryTarget(800, 800)).toEqual({ width: 800, height: 800 });
    expect(instagramStoryTarget(1600, 900)).toEqual({ width: 1080, height: 608 });
  });
});

describe('instagramTarget', () => {
  it('crops a 9:16 story canvas to the closest allowed feed ratio (4:5)', () => {
    expect(instagramTarget(1080, 1920)).toEqual({ width: 1080, height: 1350, changed: true });
  });

  it('downscales a 2160 square to 1080 without cropping', () => {
    expect(instagramTarget(2160, 2160)).toEqual({ width: 1080, height: 1080, changed: true });
  });

  it('turns a 1920x1200 canvas into 1080x675 (ratio kept)', () => {
    expect(instagramTarget(1920, 1200)).toEqual({ width: 1080, height: 675, changed: true });
  });

  it('crops an ultra-wide canvas to 1.91:1', () => {
    const t = instagramTarget(3000, 1000);
    expect(t.width).toBe(1080);
    expect(t.height).toBe(565);
    // 1080 / 565 is the clamped ratio, i.e. 1.91:1.
    expect(t.width / t.height).toBeCloseTo(IG_MAX_RATIO, 1);
  });

  it('leaves a valid 4:5 portrait untouched', () => {
    expect(instagramTarget(1080, 1350)).toEqual({ width: 1080, height: 1350, changed: false });
  });

  it('leaves a valid square untouched', () => {
    expect(instagramTarget(1080, 1080)).toEqual({ width: 1080, height: 1080, changed: false });
  });

  it('crops a too-tall portrait without upscaling it', () => {
    expect(instagramTarget(800, 1200)).toEqual({ width: 800, height: 1000, changed: true });
  });

  it('does not touch a small image that already fits', () => {
    expect(instagramTarget(400, 300)).toEqual({ width: 400, height: 300, changed: false });
  });

  it('upscales a tiny image to Instagram’s 320 px floor', () => {
    expect(instagramTarget(200, 200)).toEqual({ width: 320, height: 320, changed: true });
  });

  it('keeps a 16:9 landscape within the ratio range and caps it at 1080 wide', () => {
    const t = instagramTarget(1920, 1080);
    expect(t).toEqual({ width: 1080, height: 608, changed: true });
    expect(t.width / t.height).toBeGreaterThanOrEqual(IG_MIN_RATIO);
    expect(t.width / t.height).toBeLessThanOrEqual(IG_MAX_RATIO);
  });

  it('never returns an out-of-range ratio for a grid of sizes', () => {
    const sizes = [[100, 900], [900, 100], [1080, 1920], [1920, 1080], [500, 500], [3000, 4000]];
    for (const [w, h] of sizes) {
      const t = instagramTarget(w, h);
      const ratio = t.width / t.height;
      expect(ratio).toBeGreaterThanOrEqual(IG_MIN_RATIO - 0.001);
      expect(ratio).toBeLessThanOrEqual(IG_MAX_RATIO + 0.001);
    }
  });
});

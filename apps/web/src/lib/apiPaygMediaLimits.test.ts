import { describe, expect, it } from 'vitest';
import {
  PAYG_IMAGE_MAX_BYTES,
  PAYG_INSTAGRAM_STORY_MAX_BYTES,
  PAYG_VIDEO_MAX_BYTES,
  PAYG_VIDEO_PLATFORM_MAX_BYTES,
  formatPaygBytes,
  paygMediaSizeError,
  paygVideoCapBytes,
} from './apiPaygMediaLimits';

const MB = 1024 * 1024;
const GB = 1024 * MB;

describe('PAYG media limits', () => {
  it('takes 50 MB images and 10 GB videos, with per-platform video ceilings', () => {
    expect(PAYG_IMAGE_MAX_BYTES).toBe(50 * MB);
    expect(PAYG_VIDEO_MAX_BYTES).toBe(10 * GB);
    expect(PAYG_VIDEO_PLATFORM_MAX_BYTES).toEqual({
      youtube: 10 * GB,
      linkedin: 5 * GB,
      facebook: 4 * GB,
      tiktok: 4 * GB,
      tiktok_business: 4 * GB,
      pinterest: 2 * GB,
      threads: 1 * GB,
      x: 512 * MB,
      instagram: 300 * MB,
      telegram: 50 * MB,
      discord: 20 * MB,
    });
  });

  it('uses the lower Instagram Story cap', () => {
    expect(paygVideoCapBytes('instagram', 'reel')).toBe(300 * MB);
    expect(paygVideoCapBytes('instagram', 'story')).toBe(PAYG_INSTAGRAM_STORY_MAX_BYTES);
    expect(paygVideoCapBytes('tiktok')).toBe(4 * GB);
  });

  it('reports clear per-platform errors and accepts files at the cap', () => {
    expect(paygMediaSizeError('x', 'video', 512 * MB)).toBeNull();
    expect(paygMediaSizeError('x', 'video', 512 * MB + 1)).toMatch(/512 MB/);
    expect(paygMediaSizeError('instagram', 'video', 250 * MB, 'story')).toMatch(/stories allows up to 100 MB/);
    expect(paygMediaSizeError('instagram', 'video', 250 * MB, 'reel')).toBeNull();
    // Big images are shrunk per network at publish, so only the 50 MB upload cap applies.
    expect(paygMediaSizeError('facebook', 'image', 11 * MB)).toBeNull();
    expect(paygMediaSizeError('facebook', 'image', 50 * MB + 1)).toMatch(/50 MB/);
  });

  it('formats sizes compactly', () => {
    expect(formatPaygBytes(512 * MB)).toBe('512 MB');
    expect(formatPaygBytes(5 * GB)).toBe('5 GB');
    expect(formatPaygBytes(1.5 * GB)).toBe('1.5 GB');
  });
});

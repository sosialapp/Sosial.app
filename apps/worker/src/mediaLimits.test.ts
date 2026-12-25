import { describe, expect, it } from 'vitest';
import {
  assertMediaAllowed,
  formatBytes,
  IMAGE_MAX_BYTES,
  YOUTUBE_MAX_BYTES,
  YOUTUBE_MAX_DURATION_MS,
} from './mediaLimits';

const GB = 1024 * 1024 * 1024;

describe('formatBytes', () => {
  it('rounds to human units', () => {
    expect(formatBytes(512)).toBe('1 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5 MB');
    expect(formatBytes(3.4 * 1024 * 1024 * 1024)).toBe('3 GB');
  });
});

describe('assertMediaAllowed', () => {
  const noHead = async () => null;

  it('passes media inside every cap', async () => {
    await expect(
      assertMediaAllowed(
        'tiktok',
        [{ kind: 'image', byte_size: 1024 }, { kind: 'video', byte_size: 900 * 1024 * 1024 }],
        noHead,
      ),
    ).resolves.toBeUndefined();
  });

  it('rejects an image over the 5 GB upload ceiling for any provider', async () => {
    await expect(
      assertMediaAllowed('bluesky', [{ kind: 'image', byte_size: IMAGE_MAX_BYTES + 1 }], noHead),
    ).rejects.toThrow(/5 GB/);
  });

  it('uses the Zernio-style per-platform video ceilings', async () => {
    const MB = 1024 * 1024;
    await expect(
      assertMediaAllowed('x', [{ kind: 'video', byte_size: 512 * MB + 1 }], noHead),
    ).rejects.toThrow(/512 MB/);
    await expect(
      assertMediaAllowed('facebook', [{ kind: 'video', byte_size: 3 * GB }], noHead),
    ).resolves.toBeUndefined();
    await expect(
      assertMediaAllowed('facebook', [{ kind: 'video', byte_size: 4 * GB + 1 }], noHead),
    ).rejects.toThrow(/4 GB/);
    await expect(
      assertMediaAllowed('instagram', [{ kind: 'video', byte_size: 301 * MB }], noHead),
    ).rejects.toThrow(/300 MB/);
    await expect(
      assertMediaAllowed('linkedin', [{ kind: 'video', byte_size: 5 * GB }], noHead),
    ).resolves.toBeUndefined();
  });

  it('allows a 5 GB video for youtube but not tiktok', async () => {
    const big = 5 * GB;
    await expect(
      assertMediaAllowed('youtube', [{ kind: 'video', byte_size: big }], noHead),
    ).resolves.toBeUndefined();
    await expect(
      assertMediaAllowed('tiktok', [{ kind: 'video', byte_size: big }], noHead),
    ).rejects.toThrow(/limit/);
  });

  it('rejects a YouTube video over 4 hours', async () => {
    await expect(
      assertMediaAllowed(
        'youtube',
        [{ kind: 'video', byte_size: 1024, duration_ms: YOUTUBE_MAX_DURATION_MS + 1 }],
        noHead,
      ),
    ).rejects.toThrow(/4 hour/);
  });

  it('falls back to the head resolver for legacy rows with null size', async () => {
    const head = async () => IMAGE_MAX_BYTES + 5;
    await expect(
      assertMediaAllowed('facebook', [{ kind: 'image', byte_size: null }], head),
    ).rejects.toThrow(/5 GB/);
  });

  it('skips the check when size is unknown everywhere', async () => {
    await expect(
      assertMediaAllowed('x', [{ kind: 'video', byte_size: null }], noHead),
    ).resolves.toBeUndefined();
  });
});

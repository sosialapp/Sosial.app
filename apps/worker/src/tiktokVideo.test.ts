import { describe, expect, it } from 'vitest';
import { tiktokVideoSize } from './tiktokVideo';

describe('TikTok video size fit', () => {
  it('leaves valid video dimensions untouched', () => {
    expect(tiktokVideoSize(720, 1280)).toEqual({ width: 720, height: 1280, changed: false });
    expect(tiktokVideoSize(1920, 1080)).toEqual({ width: 1920, height: 1080, changed: false });
    expect(tiktokVideoSize(4096, 4096)).toEqual({ width: 4096, height: 4096, changed: false });
  });

  it('upscales a video below the 360 px floor, keeping the ratio', () => {
    expect(tiktokVideoSize(352, 624)).toEqual({ width: 360, height: 638, changed: true });
    expect(tiktokVideoSize(320, 320)).toEqual({ width: 360, height: 360, changed: true });
  });

  it('downscales a video above the 4096 px ceiling', () => {
    expect(tiktokVideoSize(5000, 5000)).toEqual({ width: 4096, height: 4096, changed: true });
    expect(tiktokVideoSize(7680, 4320)).toEqual({ width: 4096, height: 2304, changed: true });
  });

  it('refuses an aspect ratio that cannot fit both limits', () => {
    expect(tiktokVideoSize(120, 5000)).toBeNull();
  });
});

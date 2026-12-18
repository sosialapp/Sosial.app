import { describe, expect, it } from 'vitest';
import { deleteInApp } from './channelPosts';

describe('deleteInApp', () => {
  it('is true for TikTok and for accounts the worker flagged, false otherwise', () => {
    expect(deleteInApp({ provider: 'tiktok', metadata: {} })).toBe(true);
    expect(deleteInApp({ provider: 'tiktok_business', metadata: {} })).toBe(true);
    expect(deleteInApp({ provider: 'instagram', metadata: { deleteInApp: true } })).toBe(true);
    expect(deleteInApp({ provider: 'instagram', metadata: {} })).toBe(false);
    expect(deleteInApp({ provider: 'bluesky', metadata: null })).toBe(false);
  });
});

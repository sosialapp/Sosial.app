import { describe, expect, it } from 'vitest';
import { firstPostRoute, goToFirstPost, needsMedia, needsVideo, pickVariant, tomorrowAt, tooLongFor } from './firstPost';

describe('first-post step', () => {
  it('publishes straight away only where text and one photo or video are enough', () => {
    for (const p of ['facebook', 'instagram', 'threads', 'x', 'linkedin', 'bluesky', 'mastodon', 'telegram', 'discord', 'tiktok', 'tiktok_business', 'youtube']) {
      expect(firstPostRoute(p)).toBe('quick');
    }
    for (const p of ['pinterest', 'gmb', 'wordpress', 'devto', 'hashnode', 'ghost', 'nope']) {
      expect(firstPostRoute(p)).toBe('create');
    }
  });

  it('goes on to the first post only after a connect, for a workspace that never posted', () => {
    const yes = { connected: 'tiktok', hasLiveChannel: true, hasPosted: false, skipped: false };
    expect(goToFirstPost(yes)).toBe(true);
    for (const no of [{ connected: undefined }, { error: 'x' }, { hasLiveChannel: false }, { hasPosted: true }, { skipped: true }]) {
      expect(goToFirstPost({ ...yes, ...no })).toBe(false);
    }
  });

  it('knows which channels need a photo or video, and which only take video', () => {
    expect(['tiktok', 'tiktok_business', 'instagram', 'youtube'].every(needsMedia)).toBe(true);
    expect(['tiktok', 'instagram', 'youtube', 'threads'].filter(needsVideo)).toEqual(['youtube']);
  });

  it('knows Instagram needs a photo or video and Facebook does not', () => {
    expect(needsMedia('instagram')).toBe(true);
    expect(needsMedia('facebook')).toBe(false);
  });

  it('flags a post too long for X', () => {
    expect(tooLongFor('a'.repeat(281), ['facebook', 'x'])).toEqual({ provider: 'x', n: 281, max: 280 });
    expect(tooLongFor('a'.repeat(280), ['facebook', 'x'])).toBeNull();
  });

  it('takes the version written for the strictest channel', () => {
    const variants = [
      { platform: 'facebook', posts: ['long'], hashtags: [] },
      { platform: 'x', posts: ['short'], hashtags: [] },
    ];
    expect(pickVariant(variants, ['facebook', 'x'])?.posts[0]).toBe('short');
    expect(pickVariant(variants, ['facebook'])?.posts[0]).toBe('long');
    expect(pickVariant([], ['x'])).toBeNull();
  });

  it('schedules for tomorrow at the hour asked', () => {
    const d = tomorrowAt(9, new Date(2026, 11, 13, 22, 30));
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()]).toEqual([2026, 11, 14, 9, 0]);
  });
});

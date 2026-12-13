import { describe, expect, it } from 'vitest';
import { firstPostRoute, needsMedia, pickVariant, tomorrowAt, tooLongFor } from './firstPost';

describe('first-post step', () => {
  it('publishes straight away only where text and one photo or video are enough', () => {
    for (const p of ['facebook', 'instagram', 'threads', 'x', 'linkedin', 'bluesky', 'mastodon', 'telegram', 'discord']) {
      expect(firstPostRoute(p)).toBe('quick');
    }
    for (const p of ['tiktok', 'youtube', 'pinterest', 'gmb', 'wordpress', 'devto', 'hashnode', 'ghost', 'nope']) {
      expect(firstPostRoute(p)).toBe('create');
    }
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

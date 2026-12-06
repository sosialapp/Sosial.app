import { describe, expect, it } from 'vitest';
import { articleExtras } from './articleExtras';

describe('articleExtras', () => {
  it('keeps a valid slug, https canonical and clean tags', () => {
    expect(articleExtras({ slug: 'top-5-songs-2026', canonical_url: 'https://blog.example.com/top-5', tags: ['Instagram', 'social media', 'a', 'reels', 'tiktok', 'x1', 'extra'] })).toEqual({
      slug: 'top-5-songs-2026',
      canonicalUrl: 'https://blog.example.com/top-5',
      tags: ['instagram', 'socialmedia', 'reels', 'tiktok', 'x1'],
    });
  });
  it('drops anything malformed instead of failing', () => {
    expect(articleExtras({ slug: 'Bad Slug!', canonical_url: 'http://insecure.example/x', tags: [null, 5, ''] })).toEqual({ tags: [] });
    expect(articleExtras({ canonical_url: 'javascript:alert(1)' })).toEqual({ tags: [] });
    expect(articleExtras(null)).toEqual({ tags: [] });
  });
});

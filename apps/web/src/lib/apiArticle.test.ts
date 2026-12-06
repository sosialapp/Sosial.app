import { describe, expect, it } from 'vitest';
import { apiArticleOptions, nonArticleProviders, parseApiArticle } from './apiArticle';

const ok = { html: '<p>Hi</p>', markdown: 'Hi' };

describe('parseApiArticle', () => {
  it('is null when absent', () => {
    expect(parseApiArticle(undefined)).toBeNull();
    expect(parseApiArticle(null)).toBeNull();
  });

  it('accepts a rendered article with slug, tags and an https canonical', () => {
    const r = parseApiArticle({ ...ok, slug: 'top-5-songs', tags: ['Instagram', 'social media', 'x'], canonical_url: 'https://blog.example.com/p' });
    expect(r).toEqual({
      article: { html: '<p>Hi</p>', markdown: 'Hi', slug: 'top-5-songs', tags: ['instagram', 'socialmedia'], canonicalUrl: 'https://blog.example.com/p' },
    });
  });

  it('rejects a missing half, a non-object and an unsafe canonical', () => {
    expect(parseApiArticle('text')).toMatchObject({ error: expect.stringContaining('object') });
    expect(parseApiArticle({ html: '<p>x</p>' })).toMatchObject({ error: expect.stringContaining('markdown') });
    expect(parseApiArticle({ ...ok, canonical_url: 'http://x.com/p' })).toMatchObject({ error: expect.stringContaining('https') });
    expect(parseApiArticle({ ...ok, canonical_url: 'javascript:1' })).toMatchObject({ error: expect.stringContaining('https') });
    expect(parseApiArticle({ html: 'x'.repeat(250_001), markdown: 'y' })).toMatchObject({ error: expect.stringContaining('too long') });
  });

  it('drops a malformed slug instead of failing', () => {
    expect(parseApiArticle({ ...ok, slug: 'Bad Slug' })).toEqual({ article: { html: '<p>Hi</p>', markdown: 'Hi', slug: undefined, tags: [], canonicalUrl: undefined } });
  });
});

describe('article targets', () => {
  it('flags providers that are not blogging channels', () => {
    expect(nonArticleProviders(['wordpress', 'instagram', 'devto', 'x'])).toEqual(['instagram', 'x']);
    expect(nonArticleProviders(['ghost', 'hashnode'])).toEqual([]);
  });

  it('builds the worker options (extras only when set)', () => {
    expect(apiArticleOptions({ html: 'h', markdown: 'm', tags: [], slug: undefined, canonicalUrl: undefined })).toEqual({
      article: { json: { type: 'doc', content: [] }, html: 'h', markdown: 'm' },
    });
    expect(apiArticleOptions({ html: 'h', markdown: 'm', tags: ['a1'], slug: 's', canonicalUrl: 'https://c.com/x' })).toMatchObject({
      slug: 's',
      tags: ['a1'],
      canonical_url: 'https://c.com/x',
    });
  });
});

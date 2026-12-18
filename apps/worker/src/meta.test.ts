import { describe, expect, it } from 'vitest';
import { feedOf, formatsOf } from './meta.js';

function bundle(format: string | null, options: Record<string, unknown> = {}) {
  return {
    target: { id: 't', provider: 'instagram', caption: null, options, format },
    post: { id: 'p', title: '', body: '' },
    media: [],
    channel: { id: 'c', external_id: 'x', instance_url: null, metadata: null },
    secrets: { access_secret_id: null, refresh_secret_id: null, expires_at: null },
  } as unknown as Parameters<typeof formatsOf>[0];
}

describe('target formats', () => {
  it('reads the full list a new post carries', () => {
    expect(formatsOf(bundle('post', { formats: ['post', 'story'] }))).toEqual(['post', 'story']);
    expect(formatsOf(bundle('reel', { formats: ['reel', 'story'] }))).toEqual(['reel', 'story']);
  });

  it('falls back to the single format of older rows', () => {
    expect(formatsOf(bundle('story'))).toEqual(['story']);
    expect(formatsOf(bundle(null))).toEqual(['post']);
    expect(formatsOf(bundle('STORY'))).toEqual(['story']);
  });

  it('ignores junk in the list', () => {
    expect(formatsOf(bundle(null, { formats: ['post', 3, '', null] }))).toEqual(['post']);
    expect(formatsOf(bundle(null, { formats: [] }))).toEqual(['post']);
  });

  it('picks the feed half, null when the target is story only', () => {
    expect(feedOf(['post', 'story'])).toBe('post');
    expect(feedOf(['reel', 'story'])).toBe('reel');
    expect(feedOf(['story'])).toBeNull();
  });
});

describe('igPermalink', () => {
  it('uses the permalink Graph returns, never /p/<media id>/', async () => {
    const { igPermalink } = await import('./meta.js');
    const real = globalThis.fetch;
    let asked = '';
    globalThis.fetch = (async (url: any) => {
      asked = String(url);
      return new Response(JSON.stringify({ permalink: 'https://www.instagram.com/p/Dg6NpIAH0VK/', id: '179' }), { status: 200 });
    }) as typeof fetch;
    try {
      expect(await igPermalink('179', 'tok')).toBe('https://www.instagram.com/p/Dg6NpIAH0VK/');
      expect(asked).toContain('/179?fields=permalink');
      globalThis.fetch = (async () => new Response(JSON.stringify({ error: { message: 'x' } }), { status: 400 })) as typeof fetch;
      expect(await igPermalink('179', 'tok')).toBe('');
    } finally {
      globalThis.fetch = real;
    }
  });
});

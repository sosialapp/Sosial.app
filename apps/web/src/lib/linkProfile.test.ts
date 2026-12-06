import { describe, expect, it } from 'vitest';
import { cleanProfile, hasProfile, isBigHeader, PROFILE_MAX } from './linkProfile';

const ID = '77777777-7777-4777-8777-777777777777';

describe('profile header', () => {
  it('keeps one-line text, capped, and drops what it doesn’t know', () => {
    expect(cleanProfile({ headline: '  Founder\n\tat   Sosial ', location: 'Kuala Lumpur', junk: true })).toEqual({ headline: 'Founder at Sosial', location: 'Kuala Lumpur' });
    expect(cleanProfile({ headline: 'x'.repeat(200) }).headline).toHaveLength(PROFILE_MAX.headline);
    expect(cleanProfile({ headline: '   ', location: 42 })).toEqual({});
    expect(cleanProfile(null)).toEqual({});
  });

  it('takes a picture or clip as the cover, only by id', () => {
    expect(cleanProfile({ cover: { kind: 'image', media_id: ID } })).toEqual({ cover: { kind: 'image', media_id: ID } });
    expect(cleanProfile({ cover: { kind: 'video', media_id: ID, extra: 1 } })).toEqual({ cover: { kind: 'video', media_id: ID } });
    expect(cleanProfile({ cover: { kind: 'gif', media_id: ID } })).toEqual({});
    expect(cleanProfile({ cover: { kind: 'image', media_id: 'https://evil.example/x.png' } })).toEqual({});
  });

  it('knows the header layouts, and when a page has none of this', () => {
    expect(cleanProfile({ header: 'side', avatar: 'hide' })).toEqual({ header: 'side', avatar: 'hide' });
    expect(cleanProfile({ header: 'stack', avatar: 'show' })).toEqual({});
    for (const header of ['hero', 'poster', 'blob'] as const) expect(cleanProfile({ header })).toEqual({ header });
    expect(isBigHeader('hero')).toBe(true);
    expect(isBigHeader('side')).toBe(false);
    expect(isBigHeader(undefined)).toBe(false);
    expect(hasProfile({})).toBe(false);
    expect(hasProfile({ location: 'KL' })).toBe(true);
  });
});

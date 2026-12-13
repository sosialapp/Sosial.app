import { describe, expect, it } from 'vitest';
import { cleanProfile, hasProfile, isFormPage, isBigHeader, PROFILE_MAX, SHARE_MAX } from './linkProfile';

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

describe('share preview (p229)', () => {
  it('keeps a trimmed title, description and picture, capped', () => {
    const p = cleanProfile({ share: { title: `  ${'T'.repeat(90)}  `, desc: 'Line one\nline two', media_id: ID, junk: 1 } });
    expect(p.share).toEqual({ title: 'T'.repeat(SHARE_MAX.title), desc: 'Line one line two', media_id: ID });
  });
  it('drops an empty or broken share, and it never changes the header', () => {
    expect(cleanProfile({ share: { title: '  ', media_id: 'nope' } }).share).toBeUndefined();
    expect(cleanProfile({ share: 'x' }).share).toBeUndefined();
    expect(hasProfile(cleanProfile({ share: { title: 'Hi' } }))).toBe(false);
  });
});

describe('form pages', () => {
  it('keeps the page kind and the header switch, nothing else', () => {
    expect(cleanProfile({ kind: 'form', formHeader: true })).toEqual({ kind: 'form', formHeader: true });
    expect(cleanProfile({ kind: 'shop', formHeader: 'yes' })).toEqual({});
    expect(isFormPage(cleanProfile({ kind: 'form' }))).toBe(true);
    expect(isFormPage({})).toBe(false);
  });
  it('does not switch the link page to the profile header', () => {
    expect(hasProfile({ kind: 'form', formHeader: true })).toBe(false);
  });
});


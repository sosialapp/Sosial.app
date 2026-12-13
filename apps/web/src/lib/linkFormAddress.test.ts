import { describe, expect, it } from 'vitest';
import { cleanFields, fieldMediaIds } from './linkForms';
import { pagePath } from './linkProfile';
import { FORM_CODE_RE, randomFormCode } from './linkPage';
import { cleanTarget, SHORT_CODE_RE } from './shortLinks';

const MEDIA = '0b5f3c2e-1a2b-4c3d-8e9f-0a1b2c3d4e5f';

describe('form questions with a description and media (Google Forms style)', () => {
  it('keeps a description and a picture or clip', () => {
    const [q] = cleanFields([{ id: 'abcd1234', type: 'short', label: 'Your logo?', help: '  PNG works best \r\n ', media: { id: MEDIA, kind: 'video' } }]);
    expect(q.help).toBe('PNG works best');
    expect(q.media).toEqual({ id: MEDIA, kind: 'video' });
  });
  it('drops media that is not a media id, and empty descriptions', () => {
    const [q] = cleanFields([{ id: 'abcd1234', type: 'short', label: 'Q', help: '   ', media: { id: 'javascript:alert(1)', kind: 'image' } }]);
    expect(q.help).toBeUndefined();
    expect(q.media).toBeUndefined();
  });
  it('lists the media to sign, pictures and clips apart', () => {
    expect(fieldMediaIds([{ media: { id: MEDIA, kind: 'image' } }, { media: { id: MEDIA.replace('0b', '1c'), kind: 'video' } }, {}])).toEqual({ images: [MEDIA], videos: [MEDIA.replace('0b', '1c')] });
  });
});

describe('form addresses use a random code (p242)', () => {
  it('makes a link code the database accepts as it is (p245)', () => {
    const codes = Array.from({ length: 200 }, randomFormCode);
    for (const c of codes) expect(c).toMatch(FORM_CODE_RE);
    expect(new Set(codes).size).toBe(codes.length);
  });
  it('shares a form page at /f/<code>', () => {
    expect(pagePath({ handle: 'maya', form_code: 'k7Qx9mPa', profile: { kind: 'form' } })).toBe('/f/k7Qx9mPa');
  });
  it('keeps /@handle for link-in-bio pages and forms without a code yet', () => {
    expect(pagePath({ handle: 'maya', form_code: 'k7Qx9mPa', profile: {} })).toBe('/@maya');
    expect(pagePath({ handle: 'maya', profile: { kind: 'form' } })).toBe('/@maya');
    expect(pagePath({ handle: 'maya', form_code: 'bad', profile: { kind: 'form' } })).toBe('/@maya');
  });
});

describe('link shortener (p243)', () => {
  it('adds https and refuses what is not a web address', () => {
    expect(cleanTarget('example.com/a?b=1')).toEqual({ url: 'https://example.com/a?b=1' });
    expect('error' in cleanTarget('javascript:alert(1)')).toBe(true);
    expect('error' in cleanTarget('')).toBe(true);
  });
  it('refuses a short link to a short link', () => {
    expect('error' in cleanTarget('https://example.com/s/Ab3dE6g', 'https://example.com')).toBe(true);
    expect('error' in cleanTarget('https://www.example.com/s/Ab3dE6g', 'https://example.com/')).toBe(true);
    expect(cleanTarget('https://other.org/s/Ab3dE6g', 'https://example.com')).toEqual({ url: 'https://other.org/s/Ab3dE6g' });
  });
  it('codes are 7 letters and digits', () => {
    expect(SHORT_CODE_RE.test('Ab3dE6g')).toBe(true);
    expect(SHORT_CODE_RE.test('Ab3dE6')).toBe(false);
  });
});

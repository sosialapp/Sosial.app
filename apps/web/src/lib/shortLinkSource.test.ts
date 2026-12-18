import { describe, expect, it } from 'vitest';
import { clickSource } from './shortLinkSource';

const short = (q = '') => new URL(`https://social.example.com/s/AbC1234${q}`);

describe('clickSource', () => {
  it('reads utm_source first and normalises aliases', () => {
    expect(clickSource(short('?utm_source=FB'), 'https://www.google.com/')).toBe('facebook');
    expect(clickSource(short('?utm_source=newsletter'), 'https://www.google.com/')).toBe('newsletter');
  });

  it('maps referrer hosts to familiar sources', () => {
    expect(clickSource(short(), 'https://l.facebook.com/l.php?u=x')).toBe('facebook');
    expect(clickSource(short(), 'https://www.instagram.com/')).toBe('instagram');
    expect(clickSource(short(), 'https://www.google.co.uk/')).toBe('google');
    expect(clickSource(short(), 'https://t.co/abc')).toBe('x');
    expect(clickSource(short(), 'https://wa.me/123')).toBe('whatsapp');
    expect(clickSource(short(), 'https://news.ycombinator.com/')).toBe('news.ycombinator.com');
  });

  it('falls back to direct without a referrer', () => {
    expect(clickSource(short(), null)).toBe('direct');
    expect(clickSource(short(), '')).toBe('direct');
  });
});

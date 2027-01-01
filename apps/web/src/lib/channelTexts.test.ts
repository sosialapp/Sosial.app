import { describe, expect, it } from 'vitest';
import { captionsFor, hasOwnText, savedTexts, textFor, writeText } from './channelTexts';
import { checkCompatibility } from './compat';
import { channelTextMessages } from './i18n/channelTexts';

describe('a different text per channel', () => {
  it('follows the shared text until a channel gets its own', () => {
    const texts = writeText({}, 'x', 'Short one', 'Hello');
    expect(textFor(texts, 'x', 'Hello')).toBe('Short one');
    expect(textFor(texts, 'ig', 'Hello')).toBe('Hello');
    // The shared text can change later; only the channels without their own move.
    expect(textFor(texts, 'x', 'Hello again')).toBe('Short one');
    expect(textFor(texts, 'ig', 'Hello again')).toBe('Hello again');
  });

  it('typed back to the shared text follows it again', () => {
    const texts = writeText(writeText({}, 'x', 'Hello!', 'Hello'), 'x', 'Hello', 'Hello');
    expect(texts).toEqual({});
    expect(textFor(texts, 'x', 'New')).toBe('New');
  });

  it('a blank own text posts the shared one, never nothing', () => {
    const texts = writeText({}, 'x', '  ', 'Hello');
    expect(hasOwnText(texts, 'x', 'Hello')).toBe(false);
    expect(textFor(texts, 'x', 'Hello')).toBe('Hello');
    expect(captionsFor(texts, ['x'], 'Hello')).toEqual({});
  });

  it('saves only the picked channels that differ', () => {
    const texts = { x: ' Short ', ig: 'Hello', gone: 'Other' };
    expect(captionsFor(texts, ['x', 'ig', 'fb'], 'Hello')).toEqual({ x: { caption: 'Short' } });
  });

  it('reopening a saved post brings back what was saved', () => {
    const shared = 'Hello';
    const texts = { x: 'Short', li: 'A longer one' };
    const ids = ['x', 'li', 'ig'];
    const out = captionsFor(texts, ids, shared);
    const rows = ids.map((id) => ({ channel_id: id, caption: out[id]?.caption ?? shared }));
    expect(savedTexts(rows, shared)).toEqual(texts);
    // No shared text: media only on Instagram, words on the others.
    expect(savedTexts([{ channel_id: 'x', caption: 'Short' }, { channel_id: 'ig', caption: '' }], '')).toEqual({ x: 'Short' });
    expect(savedTexts([{ channel_id: 'old', caption: null }], 'Hello')).toEqual({});
  });

  it('length is checked on the text each channel really gets', () => {
    const long = 'a'.repeat(400);
    const parts = [{ body: long, kinds: [] }];
    const over = (body?: string) => checkCompatibility([{ provider: 'x', body }, { provider: 'linkedin' }], { thread: false, parts }).map((i) => i.provider);
    expect(over()).toEqual(['x']);
    expect(over('Short')).toEqual([]);
    // And the other way round: a short shared text does not hide a long own one.
    expect(
      checkCompatibility([{ provider: 'x', body: long }], { thread: false, parts: [{ body: 'Short', kinds: [] }] }),
    ).toHaveLength(1);
  });

  it('every language has every label', () => {
    const keys = Object.keys(channelTextMessages.en);
    for (const [locale, m] of Object.entries(channelTextMessages)) {
      for (const k of keys) expect(m[k], `${locale}.${k}`).toBeTruthy();
      expect(m.only, locale).toContain('{n}');
      expect(Object.values(m).join('')).not.toMatch(/[\u2013\u2014]/);
    }
  });
});

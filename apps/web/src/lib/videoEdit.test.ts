import { describe, expect, it } from 'vitest';
import { clipAt, clock, frameSize, offsetsOf, placeClip, splitAt, textShows, totalLength, wrapText, type Clip } from './videoEdit';

const clip = (id: string, start: number, end: number): Clip => ({
  id, start, end, file: new Blob(), name: `${id}.mp4`, duration: 20, width: 1080, height: 1920, hasAudio: true, muted: false,
});
const two = [clip('a', 2, 5), clip('b', 0, 4)];

describe('timeline', () => {
  it('adds the kept parts up', () => {
    expect(totalLength(two)).toBe(7);
    expect(offsetsOf(two)).toEqual([0, 3]);
  });
  it('finds the clip and its own moment', () => {
    expect(clipAt(two, 1)).toEqual({ index: 0, local: 3 });
    expect(clipAt(two, 3)).toEqual({ index: 1, local: 0 });
    expect(clipAt(two, 99)).toEqual({ index: 1, local: 4 });
    expect(clipAt([], 0)).toBeNull();
  });
  it('splits without losing time, and not into slivers', () => {
    const cut = splitAt(two, 1, 'c')!;
    expect(cut.map((c) => [c.id, c.start, c.end])).toEqual([['a', 2, 3], ['c', 3, 5], ['b', 0, 4]]);
    expect(totalLength(cut)).toBe(7);
    expect(splitAt(two, 0.1, 'c')).toBeNull();
    expect(splitAt(two, 2.9, 'c')).toBeNull();
  });
});

describe('frame', () => {
  it('uses even sides no longer than 1920', () => {
    expect(frameSize('original', { width: 2160, height: 3840 })).toEqual({ width: 1080, height: 1920 });
    expect(frameSize('original', { width: 405, height: 721 })).toEqual({ width: 406, height: 722 });
    expect(frameSize('1:1')).toEqual({ width: 1080, height: 1080 });
  });
  it('shows a wide clip whole, or crops it to fill', () => {
    expect(placeClip(1920, 1080, 1080, 1920, false)).toEqual({ x: 0, y: 656.25, w: 1080, h: 607.5 });
    const full = placeClip(1920, 1080, 1080, 1920, true);
    expect(full.h).toBeCloseTo(1920);
    expect(full.x).toBeLessThan(0);
  });
});

describe('text', () => {
  const measure = (s: string) => Array.from(s).length;
  it('wraps words, breaks long ones and keeps new lines', () => {
    expect(wrapText('buy one now', 7, measure)).toEqual(['buy one', 'now']);
    expect(wrapText('abcdefgh', 3, measure)).toEqual(['abc', 'def', 'gh']);
    expect(wrapText('a\nb', 9, measure)).toEqual(['a', 'b']);
    expect(wrapText('限定セール中', 3, measure)).toEqual(['限定セ', 'ール中']);
  });
  it('shows only in its time', () => {
    expect(textShows({ from: 1, to: 2 }, 0.9)).toBe(false);
    expect(textShows({ from: 1, to: 2 }, 1)).toBe(true);
    expect(textShows({ from: 1, to: 2 }, 2)).toBe(false);
    expect(textShows({ from: 1, to: null }, 500)).toBe(true);
  });
});

it('writes times', () => {
  expect(clock(65.26)).toBe('1:05.3');
  expect(clock(59.97)).toBe('1:00.0');
});

it('has every word in every language', async () => {
  const { videoEditorKeys, videoEditorMessages } = await import('./i18n/videoEditor');
  for (const [locale, words] of Object.entries(videoEditorMessages)) {
    for (const key of videoEditorKeys) {
      expect(words[key], `${locale}.${key}`).toBeTruthy();
      const holes = (s: string) => s.match(/\{\w+\}/g) ?? [];
      expect(holes(words[key]), `${locale}.${key}`).toEqual(holes(videoEditorMessages.en[key]));
    }
    expect(Object.keys(words)).toEqual([...videoEditorKeys]);
  }
});

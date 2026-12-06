import { describe, expect, it } from 'vitest';
import {
  byHour,
  composeHref,
  createAtFor,
  isoAt,
  parseComposeAt,
  quarterAt,
  slotPast,
  slotStart,
} from './calendarSlots';

const key = '2026-12-07';
const at = (h: number, m = 0) => new Date(2026, 11, 7, h, m, 0, 0).getTime();

describe('quarterAt', () => {
  it('maps the pointer to the quarter hour under it', () => {
    expect(quarterAt(0, 60)).toBe(0);
    expect(quarterAt(14, 60)).toBe(0);
    expect(quarterAt(15, 60)).toBe(15);
    expect(quarterAt(31, 60)).toBe(30);
    expect(quarterAt(59, 60)).toBe(45);
  });
  it('clamps out-of-range and bad input', () => {
    expect(quarterAt(-5, 60)).toBe(0);
    expect(quarterAt(200, 60)).toBe(45);
    expect(quarterAt(10, 0)).toBe(0);
    expect(quarterAt(Number.NaN, 60)).toBe(0);
  });
});

describe('slots', () => {
  it('starts a slot at the local top of the hour', () => {
    expect(slotStart(key, 9)).toBe(at(9));
    expect(isoAt(key, 9, 30)).toBe(new Date(at(9, 30)).toISOString());
  });
  it('is past only once the whole hour has gone', () => {
    expect(slotPast(key, 9, at(9, 59))).toBe(false);
    expect(slotPast(key, 9, at(10))).toBe(true);
    expect(slotPast(key, 11, at(10))).toBe(false);
  });
});

describe('createAtFor', () => {
  it('opens a future slot at the top of its hour', () => {
    expect(createAtFor(key, 15, at(9, 10))).toBe(new Date(at(15)).toISOString());
  });
  it('uses the next accepted five-minute mark in the current hour', () => {
    // 9:12 now → queue accepts 9:13 → first 5-minute mark after 9:14 is 9:15.
    expect(createAtFor(key, 9, at(9, 12))).toBe(new Date(at(9, 15)).toISOString());
  });
  it('refuses a slot that is gone', () => {
    expect(createAtFor(key, 8, at(9, 12))).toBeNull();
    expect(createAtFor(key, 9, at(9, 58))).toBeNull();
  });
});

describe('compose link', () => {
  it('round-trips the time through ?at=', () => {
    const iso = new Date(at(15)).toISOString();
    const href = composeHref(iso);
    expect(href.startsWith('/post?at=')).toBe(true);
    const raw = new URLSearchParams(href.split('?')[1]).get('at');
    expect(parseComposeAt(raw)).toBe(iso);
  });
  it('falls back to the plain composer and ignores junk', () => {
    expect(composeHref(null)).toBe('/post');
    expect(parseComposeAt('not a date')).toBeNull();
    expect(parseComposeAt(null)).toBeNull();
  });
});

describe('byHour', () => {
  it('buckets by local hour and skips undated items', () => {
    const items = [
      { id: 'a', at: new Date(at(9, 5)).toISOString() },
      { id: 'b', at: new Date(at(9, 50)).toISOString() },
      { id: 'c', at: new Date(at(14)).toISOString() },
      { id: 'd', at: null },
    ];
    const m = byHour(items, (i) => i.at);
    expect(m.get(9)?.map((i) => i.id)).toEqual(['a', 'b']);
    expect(m.get(14)?.map((i) => i.id)).toEqual(['c']);
    expect([...m.keys()].sort()).toEqual([14, 9].sort());
  });
});

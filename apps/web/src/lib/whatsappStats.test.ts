import { describe, expect, it } from 'vitest';
import { barsOf, busiest, changeText, hourText, niceMax, readDays, replyChange, share, timeText, type StatDay, type StatTotals } from './whatsappStats';

const days = (n: number): StatDay[] => Array.from({ length: n }, (_, i) => ({ day: new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10), in: 1, out: 2, auto: 3 }));

describe('whatsapp stats', () => {
  it('draws days, and weeks for 90 days', () => {
    expect(barsOf(days(30))).toHaveLength(30);
    expect(barsOf(days(7))[0]).toMatchObject({ label: '1 Oct', long: 'Thursday 1 October' });
    const w = barsOf(days(90));
    expect(w).toHaveLength(13);
    expect(w.reduce((n, b) => n + b.in, 0)).toBe(90);
    expect(w[0].in).toBe(6);
    expect(w[12]).toMatchObject({ in: 7, out: 14, auto: 21, long: '23 Dec to 29 Dec' });
  });
  it('rounds the axis', () => {
    expect([0, 1, 3, 9, 10, 11, 45, 130, 900].map(niceMax)).toEqual([2, 2, 4, 10, 10, 20, 60, 200, 1000]);
  });
  it('reads out times', () => {
    expect([20, 60, 1200, 3600, 5400, 86_400, 100_000, 86_390].map(timeText)).toEqual(['under 1 min', '1 min', '20 min', '1 h', '1 h 30 min', '1 day', '1 day 4 h', '1 day']);
    expect([0, 9, 12, 23].map(hourText)).toEqual(['12 am', '9 am', '12 pm', '11 pm']);
  });
  it('compares only what is fair', () => {
    expect(changeText({ full: false, days: 30 }, 5, 1)).toBeNull();
    expect(changeText({ full: true, days: 30 }, 5, 1)).toBe('4 more than the 30 days before');
    expect(changeText({ full: true, days: 7 }, 1, 1)).toBe('Same as the 7 days before');
    const t = (reply: number | null) => ({ reply }) as StatTotals;
    expect(replyChange({ full: true, days: 7, now: t(600), before: t(1200) })).toBe('10 min faster than the 7 days before');
    expect(replyChange({ full: true, days: 7, now: t(null), before: t(1200) })).toBeNull();
  });
  it('finds the busiest hours', () => {
    const h = Array<number>(24).fill(0);
    expect(busiest(h)).toBeNull();
    h[14] = 5;
    expect(busiest(h)).toBe('2 pm to 4 pm');
    h[23] = 4; h[0] = 4;
    expect(busiest(h)).toBe('11 pm to 1 am');
  });
  it('small things', () => {
    expect([share(1, 3), share(1, 0)]).toEqual([33, 0]);
    expect([readDays('7'), readDays('8'), readDays(undefined)]).toEqual([7, 30, 30]);
  });
});

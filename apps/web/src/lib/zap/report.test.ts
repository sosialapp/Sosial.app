import { describe, expect, it } from 'vitest';
import { moneyText, reportTiles, safeUrl, weekLabel } from './report';

describe('weekLabel', () => {
  it('reads like a person would say it', () => {
    expect(weekLabel('2026-12-07', '2026-12-13')).toBe('7 to 13 Dec');
    expect(weekLabel('2026-12-28')).toBe('28 Dec to 3 Jan');
    expect(weekLabel('nope')).toBe('Last week');
  });
});

describe('reportTiles', () => {
  it('shows deals with what they are made of, and changes vs last week', () => {
    const t = reportTiles({
      zap: { replies_sent: 30, sent_auto: 12, dms_sent: 10, posts_scheduled: 4, posts_published: 3 },
      derived: { hours_saved: 3, views_change_pct: -31, engagement_change_pct: 5 },
      deals: { marked: 2, marked_value: [{ currency: 'myr', amount: 450 }], orders: 1, order_value: [], signups: 0 },
      reach: { views: 16737, engagement: 184, followers: { now: 400, change: 9, channels: 7 } },
      clicks: { link_page_clicks: 2, zap_links: null },
    });
    const by = Object.fromEntries(t.map((x) => [x.label, x]));
    expect(by['Deals']).toEqual({ label: 'Deals', value: '3', note: '2 marked, 1 order · MYR 450' });
    expect(by['Replies by Zap'].note).toBe('12 by autopilot');
    expect(by['Views'].note).toBe('-31% vs last week');
    expect(by['Likes, comments, shares'].note).toBe('+5% vs last week');
    expect(by['Followers']).toMatchObject({ value: '400', note: '+9 this week' });
    expect(by['Link page clicks'].note).toBeUndefined();
  });

  it('survives an empty report', () => {
    expect(reportTiles({}).find((x) => x.label === 'Followers')?.value).toBe('n/a');
  });
});

describe('helpers', () => {
  it('formats money and keeps only https links', () => {
    expect(moneyText([{ currency: 'usd', amount: 1234.5 }, { currency: 'MYR', amount: 10 }])).toBe('USD 1,234.5 + MYR 10');
    expect(moneyText(null)).toBe('');
    expect(safeUrl('javascript:alert(1)')).toBeNull();
    expect(safeUrl('https://tiktok.com/x')).toBe('https://tiktok.com/x');
  });
});

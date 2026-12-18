import { describe, expect, it } from 'vitest';
import { derive, normNumber, pct, plainHeadline, readReview, reviewInput, reviewNumbers, unknownNumber, type WeekStats } from './zapReport';

const week = (over: Partial<WeekStats> = {}): WeekStats => ({
  week: { start: '2026-12-07', end: '2026-12-13', timezone: 'Asia/Kuala_Lumpur' },
  goal: 'sales',
  zap: { posts_scheduled: 4, replies_sent: 30, dms_sent: 10, rules_saved: 1, waiting_now: 2 },
  deals: { marked: 2, marked_value: [{ currency: 'MYR', amount: 450 }], orders: 1, order_value: [{ currency: 'MYR', amount: 120 }], signups: 3 },
  clicks: { link_page_views: 44, link_page_clicks: 2, zap_links_total: 0, zap_links: null },
  reach: {
    posts: 217, views: 16737, likes: 143, comments: 7, shares: 34, saves: 0, engagement: 184,
    prev: { posts: 242, views: 24154, engagement: 291 },
    followers: { before: 391, now: 400, change: 9, channels: 7 },
  },
  networks: [{ provider: 'tiktok', posts: 19, views: 5763, engagement: 119 }],
  formats: [{ format: 'video', posts: 463, avg_engagement: 2.3, avg_views: 152 }],
  top: [{ provider: 'tiktok', url: 'https://t.co/x?a=99999', text: 'Race video', format: 'video', views: 930, engagement: 12 }],
  weakest: [],
  ...over,
});

describe('derive', () => {
  it('counts time saved, deals and week-on-week change', () => {
    const d = derive(week());
    // 30*2 + 10*3 + 4*20 + 1*10 = 180 minutes
    expect(d).toEqual({ hours_saved: 3, replies: 30, deals: 6, views_change_pct: -31, engagement_change_pct: -37 });
    expect(pct(5, 0)).toBeNull();
  });
});

describe('numbers', () => {
  it('normalises the ways a number is written', () => {
    expect(['16,737', '16737.', '07', '1.50', '2.3'].map(normNumber)).toEqual(['16737', '16737', '7', '1.5', '2.3']);
  });

  it('allows only numbers in the data, and small counts', () => {
    const known = reviewNumbers(week(), derive(week()));
    expect(unknownNumber('Views fell 31% to 16,737 and you gained 9 followers.', known)).toBeNull();
    expect(unknownNumber('Try 2 more videos on TikTok.', known)).toBeNull();
    expect(unknownNumber('You closed 14 deals worth RM 450.', known)).toBe('14');
    expect(unknownNumber('Deals worth RM 5,000.', known)).toBe('5,000');
    expect(unknownNumber('Engagement is up 250%.', known)).toBe('250');
    expect(unknownNumber('From 7 to 13 December.', known)).toBeNull();
    expect(unknownNumber('In 2026 you did well.', known)).toBe('2026');
  });
});

describe('readReview', () => {
  it('drops sentences with invented numbers and keeps the rest', () => {
    const r = readReview(
      {
        headline: 'Zap answered 30 comments and 10 messages \u2014 and saved you 3 hours.',
        worked: ['TikTok led with 119 likes, comments and shares.', 'You reached 50,000 people.', 42],
        watch: ['Views fell 31% from last week.', 'a', 'b'],
        next_week: ['More short videos.'],
        focus: { more: ['videos'], less: ['plain text posts', 'posts at 3am with 77 hashtags'] },
      },
      week(),
      derive(week()),
    );
    expect(r.headline).toBe('Zap answered 30 comments and 10 messages, and saved you 3 hours.');
    expect(r.worked).toEqual(['TikTok led with 119 likes, comments and shares.']);
    expect(r.watch).toEqual(['Views fell 31% from last week.', 'a']);
    expect(r.focus).toEqual({ more: ['videos'], less: ['plain text posts'] });
    expect(r.plain).toBeUndefined();
  });

  it('falls back to a plain headline when the AI invents one or sends nothing', () => {
    const s = week();
    const d = derive(s);
    expect(readReview({ headline: 'You made 99 sales!' }, s, d)).toMatchObject({
      headline: 'Zap this week: 4 posts scheduled, 30 replies, 10 messages, 6 deals.', plain: true, worked: [],
    });
    expect(readReview(null, s, d).plain).toBe(true);
  });

  it('plain headlines for quiet weeks', () => {
    const quiet = week({ zap: {}, deals: { marked: 0, marked_value: [], orders: 0, order_value: [], signups: 0 } });
    expect(plainHeadline(quiet, derive(quiet))).toBe('Your posts got 16,737 views this week.');
    const silent = week({ zap: {}, deals: { marked: 0, marked_value: [], orders: 0, order_value: [], signups: 0 }, reach: { ...week().reach, views: 0 } });
    expect(plainHeadline(silent, derive(silent))).toBe('A quiet week. Zap is ready when people write to you.');
  });
});

describe('reviewInput', () => {
  it('sends the AI the numbers without post links', () => {
    const t = reviewInput(week(), derive(week()));
    expect(t).not.toContain('https://');
    expect(JSON.parse(t).derived.hours_saved).toBe(3);
  });
});

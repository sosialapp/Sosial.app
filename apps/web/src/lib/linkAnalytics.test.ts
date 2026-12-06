import { describe, expect, it, vi } from 'vitest';
import { functionSql, grantsTo, schemaSql, tableSql } from './testSchema';
import { analyticsCsv, countryName, deviceOf, fillDays, readAnalytics } from './linkAnalytics';

vi.mock('server-only', () => ({}));

const B = '17171717-1717-4717-8717-171717171717';

describe('link page analytics', () => {
  it('tells phones, tablets and computers apart', () => {
    expect(deviceOf('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148')).toBe('mobile');
    expect(deviceOf('Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari/537.36')).toBe('mobile');
    expect(deviceOf('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)')).toBe('tablet');
    expect(deviceOf('Mozilla/5.0 (Linux; Android 13; SM-X700) Safari/537.36')).toBe('tablet');
    expect(deviceOf('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120')).toBe('desktop');
    expect(deviceOf(null)).toBeNull();
  });

  it('reads the database’s answer into totals and breakdowns', () => {
    const a = readAnalytics({
      days: [
        { day: '2026-11-30', views: 4, visitors: 3, clicks: 2 },
        { day: '2026-11-29', views: '6', visitors: 5, clicks: 1 },
        { views: 99 },
      ],
      dims: [
        { dim: 'referrer', key: 'instagram.com', views: 7, clicks: 0 },
        { dim: 'referrer', key: 'tiktok.com', views: 9, clicks: 0 },
        { dim: 'country', key: 'MY', views: 8, clicks: 3 },
        { dim: 'device', key: 'mobile', views: 10, clicks: 3 },
        { dim: 'block', key: B, views: 0, clicks: 3 },
        { dim: 'item', key: `${B}:2`, views: 0, clicks: 2 },
        { dim: 'item', key: 'not-a-block:1', views: 0, clicks: 9 },
        { dim: 'weird', key: 'x', views: 1, clicks: 1 },
      ],
    });
    expect(a.totals).toEqual({ views: 10, visitors: 8, clicks: 3 });
    expect(a.days.map((d) => d.day)).toEqual(['2026-11-29', '2026-11-30']);
    expect(a.referrers.map((r) => r.key)).toEqual(['tiktok.com', 'instagram.com']);
    expect(a.countries).toEqual([{ key: 'MY', views: 8, clicks: 3 }]);
    expect(a.blocks).toEqual({ [B]: 3 });
    expect(a.items).toEqual({ [B]: { 2: 2 } });
    expect(readAnalytics(null).totals).toEqual({ views: 0, visitors: 0, clicks: 0 });
  });

  it('fills quiet days with zeros, and writes a CSV', () => {
    const days = fillDays([{ day: '2026-11-29', views: 2, visitors: 1, clicks: 1 }], 3, new Date('2026-11-30T12:00:00Z'));
    expect(days).toEqual([
      { day: '2026-11-28', views: 0, visitors: 0, clicks: 0 },
      { day: '2026-11-29', views: 2, visitors: 1, clicks: 1 },
      { day: '2026-11-30', views: 0, visitors: 0, clicks: 0 },
    ]);
    expect(analyticsCsv(days)).toBe('date,views,visitors,clicks\n2026-11-28,0,0,0\n2026-11-29,2,1,1\n2026-11-30,0,0,0\n');
    expect(countryName('MY')).toBe('Malaysia');
  });

  it('counts visitors per day without keeping who they are', async () => {
    process.env.LINK_STATS_SALT = 'test-salt';
    const { visitorId, clientIp } = await import('./linkPageServer');
    const day1 = new Date('2026-11-30T10:00:00Z');
    const a = visitorId('203.0.113.5', 'Mozilla/5.0', day1)!;
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(a).not.toContain('203');
    // Same person, same day: the same id. Another day or another browser: a different one.
    expect(visitorId('203.0.113.5', 'Mozilla/5.0', new Date('2026-11-30T23:59:00Z'))).toBe(a);
    expect(visitorId('203.0.113.5', 'Mozilla/5.0', new Date('2026-12-01T00:01:00Z'))).not.toBe(a);
    expect(visitorId('203.0.113.5', 'Other', day1)).not.toBe(a);
    expect(visitorId(null, 'Mozilla/5.0', day1)).toBeNull();
    expect(clientIp(new Headers({ 'x-forwarded-for': '198.51.100.7, 10.0.0.1' }))).toBe('198.51.100.7');
    expect(clientIp(new Headers({ 'cf-connecting-ip': '192.0.2.1', 'x-forwarded-for': '10.0.0.1' }))).toBe('192.0.2.1');
  });

  it('keeps no IP addresses and lets only members read their totals (p196)', () => {
    // No IP column anywhere visits are kept; the visitor is a short hash.
    expect(tableSql('link_events')).not.toMatch(/\bip\b/i);
    expect(tableSql('link_events')).toContain("visitor ~ '^[0-9a-f]{16}$'");
    // Only the server runs the rollup.
    expect(schemaSql).toContain('REVOKE ALL ON FUNCTION public.link_stats_rollup(p_day date) FROM PUBLIC;');
    for (const role of ['anon', 'authenticated']) expect(grantsTo('FUNCTION public.link_stats_rollup(', role)).toEqual([]);
    // The owner's analytics run as the caller (row level security applies).
    expect(functionSql('link_page_analytics')).not.toContain('SECURITY DEFINER');
  });
});

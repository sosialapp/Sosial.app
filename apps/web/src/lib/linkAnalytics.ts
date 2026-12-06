/**
 * Link page analytics (Sosial Pages phase 6, slice 1): what the dashboard
 * reads from link_page_analytics() (p196), and the pieces the server uses
 * to describe a visit. No cookies, and no IP stored: a visitor is a
 * daily-rotating hash (lib/linkPageServer), so "visitors" are unique per
 * day and add up across days. Pure: shared by the server, the editor and
 * the tests.
 */

export type Device = 'mobile' | 'tablet' | 'desktop';

/** The kind of device from a user agent (tablets before phones: iPads and Android tablets). */
export function deviceOf(ua: string | null | undefined): Device | null {
  if (!ua) return null;
  if (/iPad|Tablet|PlayBook|Silk|Kindle|(Android(?!.*Mobile))/i.test(ua)) return 'tablet';
  if (/Mobi|iPhone|iPod|Android|Windows Phone|Opera Mini|IEMobile/i.test(ua)) return 'mobile';
  return 'desktop';
}

export interface DayTotals {
  day: string;
  views: number;
  visitors: number;
  clicks: number;
}

export interface Breakdown {
  key: string;
  views: number;
  clicks: number;
}

export interface PageAnalytics {
  days: DayTotals[];
  totals: { views: number; visitors: number; clicks: number };
  referrers: Breakdown[];
  countries: Breakdown[];
  devices: Breakdown[];
  /** Clicks per block id. */
  blocks: Record<string, number>;
  /** Clicks per item inside a block (dropdown links, collection products): block id → index → clicks. */
  items: Record<string, Record<number, number>>;
}

export const EMPTY_ANALYTICS: PageAnalytics = { days: [], totals: { views: 0, visitors: 0, clicks: 0 }, referrers: [], countries: [], devices: [], blocks: {}, items: {} };

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : 0);
const byViews = (a: Breakdown, b: Breakdown) => b.views - a.views || b.clicks - a.clicks || a.key.localeCompare(b.key);

/** link_page_analytics()'s answer, checked and shaped for the dashboard. */
export function readAnalytics(raw: unknown): PageAnalytics {
  if (!raw || typeof raw !== 'object') return EMPTY_ANALYTICS;
  const r = raw as { days?: unknown; dims?: unknown };
  const days: DayTotals[] = (Array.isArray(r.days) ? r.days : [])
    .filter((d): d is Record<string, unknown> => !!d && typeof d === 'object' && typeof (d as { day?: unknown }).day === 'string')
    .map((d) => ({ day: String(d.day).slice(0, 10), views: num(d.views), visitors: num(d.visitors), clicks: num(d.clicks) }))
    .sort((a, b) => a.day.localeCompare(b.day));
  const out: PageAnalytics = {
    days,
    totals: days.reduce((t, d) => ({ views: t.views + d.views, visitors: t.visitors + d.visitors, clicks: t.clicks + d.clicks }), { views: 0, visitors: 0, clicks: 0 }),
    referrers: [],
    countries: [],
    devices: [],
    blocks: {},
    items: {},
  };
  for (const d of Array.isArray(r.dims) ? r.dims : []) {
    if (!d || typeof d !== 'object') continue;
    const { dim, key } = d as { dim?: unknown; key?: unknown };
    if (typeof key !== 'string' || !key) continue;
    const row = { key, views: num((d as { views?: unknown }).views), clicks: num((d as { clicks?: unknown }).clicks) };
    if (dim === 'referrer') out.referrers.push(row);
    else if (dim === 'country') out.countries.push(row);
    else if (dim === 'device') out.devices.push(row);
    else if (dim === 'block') out.blocks[key] = row.clicks;
    else if (dim === 'item') {
      const m = /^([0-9a-f-]{36}):(\d{1,2})$/i.exec(key);
      if (m) (out.items[m[1]] ??= {})[Number(m[2])] = row.clicks;
    }
  }
  out.referrers.sort(byViews);
  out.countries.sort(byViews);
  out.devices.sort(byViews);
  return out;
}

/** Every day in the window, with zeros where nobody came (so the chart doesn't skip days). */
export function fillDays(days: DayTotals[], count: number, today = new Date()): DayTotals[] {
  const have = new Map(days.map((d) => [d.day, d]));
  const end = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  return Array.from({ length: count }, (_, i) => {
    const day = new Date(end - (count - 1 - i) * 86400000).toISOString().slice(0, 10);
    return have.get(day) ?? { day, views: 0, visitors: 0, clicks: 0 };
  });
}

/** A country's name from its code ("MY" → "Malaysia"), or the code. */
export function countryName(code: string, locale = 'en'): string {
  try {
    return new Intl.DisplayNames([locale], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** The daily totals as a CSV file's text. */
export function analyticsCsv(days: DayTotals[]): string {
  return ['date,views,visitors,clicks', ...days.map((d) => `${d.day},${d.views},${d.visitors},${d.clicks}`)].join('\n') + '\n';
}

/**
 * The weekly Zap report on the web (docs/zap-plan.md, Phase 5). Rows come
 * from zap_reports (p303): stats from zap_week_stats plus the worker's derived
 * numbers, and the review (apps/worker/src/zapReport.ts). The email shows the
 * same tiles (supabase/functions/zap-report-email/email.ts).
 */

export interface ZapReportRow {
  id: string;
  week_start: string;
  created_at: string;
  stats: Record<string, any>;
  review: Record<string, any>;
}

export const ZAP_REPORT_COLUMNS = 'id,week_start,created_at,stats,review';

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : Number(v) || 0);
const fmt = (v: unknown) => num(v).toLocaleString('en-US');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "7 to 13 Dec" or "29 Dec to 4 Jan". */
export function weekLabel(start: string, end?: string): string {
  const a = /^(\d{4})-(\d{2})-(\d{2})$/.exec(start);
  const endIso = end ?? (a ? new Date(Date.UTC(+a[1], +a[2] - 1, +a[3] + 6)).toISOString().slice(0, 10) : '');
  const b = /^(\d{4})-(\d{2})-(\d{2})$/.exec(endIso);
  if (!a || !b) return 'Last week';
  const mon = (m: RegExpExecArray) => MONTHS[Number(m[2]) - 1] ?? '';
  return a[2] === b[2] ? `${Number(a[3])} to ${Number(b[3])} ${mon(b)}` : `${Number(a[3])} ${mon(a)} to ${Number(b[3])} ${mon(b)}`;
}

/** "MYR 450 + USD 20", or '' when there is no money. */
export function moneyText(lines: unknown): string {
  if (!Array.isArray(lines)) return '';
  return lines
    .filter((l) => l && typeof l === 'object')
    .map((l: any) => `${String(l.currency ?? '').toUpperCase()} ${num(l.amount).toLocaleString('en-US', { maximumFractionDigits: 2 })}`)
    .join(' + ');
}

export interface Tile { label: string; value: string; note?: string }

export function reportTiles(stats: Record<string, any>): Tile[] {
  const z = stats.zap ?? {};
  const d = stats.derived ?? {};
  const deals = stats.deals ?? {};
  const reach = stats.reach ?? {};
  const value = [moneyText(deals.marked_value), moneyText(deals.order_value)].filter(Boolean).join(' + ');
  const parts = [
    num(deals.marked) ? `${fmt(deals.marked)} marked` : '',
    num(deals.orders) ? `${fmt(deals.orders)} ${num(deals.orders) === 1 ? 'order' : 'orders'}` : '',
    num(deals.signups) ? `${fmt(deals.signups)} ${num(deals.signups) === 1 ? 'sign-up' : 'sign-ups'}` : '',
  ].filter(Boolean);
  const change = (v: unknown) => (typeof v === 'number' ? `${v > 0 ? '+' : ''}${v}% vs last week` : undefined);
  const f = reach.followers ?? {};
  return [
    { label: 'Time saved', value: `about ${num(d.hours_saved).toLocaleString('en-US')} h`, note: 'estimate' },
    { label: 'Replies by Zap', value: fmt(z.replies_sent), note: num(z.sent_auto) ? `${fmt(z.sent_auto)} by autopilot` : undefined },
    { label: 'Messages by Zap', value: fmt(z.dms_sent) },
    { label: 'Posts by Zap', value: fmt(z.posts_scheduled), note: num(z.posts_published) ? `${fmt(z.posts_published)} published` : undefined },
    { label: 'Deals', value: fmt(num(deals.marked) + num(deals.orders) + num(deals.signups)), note: [parts.join(', '), value].filter(Boolean).join(' · ') || undefined },
    { label: 'Views', value: fmt(reach.views), note: change(d.views_change_pct) },
    { label: 'Likes, comments, shares', value: fmt(reach.engagement), note: change(d.engagement_change_pct) },
    {
      label: 'Followers',
      value: num(f.channels) ? fmt(f.now) : 'n/a',
      note: num(f.channels) ? `${num(f.change) >= 0 ? '+' : ''}${fmt(f.change)} this week` : undefined,
    },
    {
      label: 'Link page clicks',
      value: fmt(stats.clicks?.link_page_clicks),
      note: stats.clicks?.zap_links === null || stats.clicks?.zap_links === undefined ? undefined : `${fmt(stats.clicks.zap_links)} on Zap's links`,
    },
  ];
}

export const PROVIDER_LABELS: Record<string, string> = {
  facebook: 'Facebook', instagram: 'Instagram', threads: 'Threads', bluesky: 'Bluesky', mastodon: 'Mastodon', youtube: 'YouTube',
  linkedin: 'LinkedIn', tiktok: 'TikTok', telegram: 'Telegram', vk: 'VK', pinterest: 'Pinterest', x: 'X', gmb: 'Google Business',
};
export const providerLabel = (p: string) => PROVIDER_LABELS[p] ?? p;

/** Only https links from the networks are shown as links. */
export const safeUrl = (u: unknown) => (typeof u === 'string' && /^https:\/\//.test(u) ? u : null);

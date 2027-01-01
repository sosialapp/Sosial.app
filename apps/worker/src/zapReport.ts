/**
 * Zap weekly report, the pure half (docs/zap-plan.md, Phase 5). zap.ts loads
 * the numbers (zap_week_stats, p303), asks zap-agent for a review and saves
 * it; everything here is deterministic and tested in zapReport.test.ts.
 *
 * The review may only quote numbers that are in the week's data (or derived
 * from it here). A sentence with any other number is dropped; a headline with
 * one is replaced by a plain one built from the numbers.
 */

export interface MoneyLine { currency: string; amount: number }

export interface WeekStats {
  week: { start: string; end: string; timezone: string };
  goal: string | null;
  zap: Record<string, number>;
  deals: { marked: number; marked_value: MoneyLine[]; orders: number; order_value: MoneyLine[]; signups: number };
  clicks: { link_page_views: number; link_page_clicks: number; zap_links_total: number; zap_links: number | null };
  reach: {
    posts: number; views: number; likes: number; comments: number; shares: number; saves: number; engagement: number;
    prev: { posts: number; views: number; engagement: number };
    followers: { before: number; now: number; change: number; channels: number };
  };
  /** Each YouTube channel on its own (p389). Shown to the owner, never added to the rest, not given to the AI review. */
  youtube?: { name: string; subscribers: number | null; videos: number; views: number; likes: number; comments: number }[];
  networks: { provider: string; posts: number; views: number; engagement: number }[];
  formats: { format: string; posts: number; avg_engagement: number; avg_views: number }[];
  top: { provider: string; url?: string; text: string; format: string; views: number; engagement: number }[];
  weakest: { provider: string; text: string; format: string; views: number; engagement: number }[];
}

export interface Derived {
  /** Minutes a person would have spent, as whole hours with one decimal. */
  hours_saved: number;
  replies: number;
  deals: number;
  views_change_pct: number | null;
  engagement_change_pct: number | null;
}

export interface Review {
  headline: string;
  worked: string[];
  watch: string[];
  next_week: string[];
  focus: { more: string[]; less: string[] };
  /** true when the AI's text was unusable and the plain version was used. */
  plain?: boolean;
}

const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : Number(v) || 0);

/** Minutes saved per thing Zap did (a person writing it by hand). */
export const MINUTES = { reply: 2, dm: 3, post: 20, rule: 10 } as const;

export function pct(now: number, before: number): number | null {
  if (!before) return null;
  return Math.round(((now - before) / before) * 100);
}

export function derive(s: WeekStats): Derived {
  const z = s.zap ?? {};
  const replies = n(z.replies_sent);
  const minutes = replies * MINUTES.reply + n(z.dms_sent) * MINUTES.dm + n(z.posts_scheduled) * MINUTES.post + n(z.rules_saved) * MINUTES.rule;
  return {
    hours_saved: Math.round((minutes / 60) * 10) / 10,
    replies,
    deals: n(s.deals?.marked) + n(s.deals?.orders) + n(s.deals?.signups),
    views_change_pct: pct(n(s.reach?.views), n(s.reach?.prev?.views)),
    engagement_change_pct: pct(n(s.reach?.engagement), n(s.reach?.prev?.engagement)),
  };
}

/** "16,737" and "16737" are the same number; "07" is 7; "1.50" is 1.5. */
export function normNumber(tok: string): string {
  let t = tok.replace(/[.,]+$/, '');
  t = t.replace(/,(?=\d{3}(\D|$))/g, '');
  if (/^\d+\.\d+$/.test(t)) t = String(Number(t));
  else t = t.replace(/\D/g, '').replace(/^0+(?=\d)/, '');
  return t;
}

const NUMBER = /\d[\d,.]*\d|\d/g;

/** Every number in the data, normalised, plus negatives written as plain. */
export function knownNumbers(...sources: unknown[]): Set<string> {
  const out = new Set<string>();
  for (const src of sources) {
    const text = JSON.stringify(src) ?? '';
    for (const m of text.match(NUMBER) ?? []) out.add(normNumber(m));
  }
  return out;
}

/** Numbers a review may quote: the data and the derived numbers, but not
 *  the dates (their year and month would let "12 deals" through); the days
 *  of the week's first and last day are fine ("7 to 13 December"). */
export function reviewNumbers(s: WeekStats, d: Derived): Set<string> {
  const { week, ...rest } = s;
  const known = knownNumbers(rest, d);
  for (const day of [week?.start, week?.end]) {
    const m = /-(\d{2})$/.exec(String(day ?? ''));
    if (m) known.add(normNumber(m[1]));
  }
  return known;
}

/** Small counts ("two ideas", "3 posts a week") don't need to be in the data. */
const FREE_UP_TO = 3;

/** The first number in a text that the data doesn't have, or null. */
export function unknownNumber(text: string, known: Set<string>): string | null {
  for (const m of text.match(NUMBER) ?? []) {
    const k = normNumber(m);
    if (!k) continue;
    if (/^\d+$/.test(k) && Number(k) <= FREE_UP_TO) continue;
    if (!known.has(k)) return m;
  }
  return null;
}

const clip = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

function lines(v: unknown, max: number, chars: number, known: Set<string>): string[] {
  if (!Array.isArray(v)) return [];
  return v
    .map((x) => clip(x, chars).replace(/\s*[\u2013\u2014]\s*/g, ', '))
    .filter((x) => x && !unknownNumber(x, known))
    .slice(0, max);
}

const plural = (k: number, one: string, many: string) => `${k.toLocaleString('en-US')} ${k === 1 ? one : many}`;

/** A headline built only from the numbers, for when the AI's can't be used. */
export function plainHeadline(s: WeekStats, d: Derived): string {
  const z = s.zap ?? {};
  const did: string[] = [];
  if (n(z.posts_scheduled)) did.push(plural(n(z.posts_scheduled), 'post scheduled', 'posts scheduled'));
  if (d.replies) did.push(plural(d.replies, 'reply', 'replies'));
  if (n(z.dms_sent)) did.push(plural(n(z.dms_sent), 'message', 'messages'));
  if (d.deals) did.push(plural(d.deals, 'deal', 'deals'));
  if (did.length) return `Zap this week: ${did.join(', ')}.`;
  const views = n(s.reach?.views);
  if (views) return `Your posts got ${views.toLocaleString('en-US')} views this week.`;
  return 'A quiet week. Zap is ready when people write to you.';
}

/** The AI's review, cleaned: no invented numbers, no dashes, short lists. */
export function readReview(raw: unknown, s: WeekStats, d: Derived): Review {
  const known = reviewNumbers(s, d);
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const focus = r.focus && typeof r.focus === 'object' ? (r.focus as Record<string, unknown>) : {};
  let headline = clip(r.headline, 140).replace(/\s*[\u2013\u2014]\s*/g, ', ');
  let plain = false;
  if (!headline || unknownNumber(headline, known)) {
    headline = plainHeadline(s, d);
    plain = true;
  }
  return {
    headline,
    worked: lines(r.worked, 3, 220, known),
    watch: lines(r.watch, 2, 220, known),
    next_week: lines(r.next_week, 3, 220, known),
    focus: { more: lines(focus.more, 3, 140, known), less: lines(focus.less, 3, 140, known) },
    ...(plain ? { plain: true } : {}),
  };
}

/** The data the AI sees: the week plus the derived numbers, no URLs. */
export function reviewInput(s: WeekStats, d: Derived): string {
  const strip = (rows: { url?: string }[]) => rows.map(({ url: _u, ...rest }) => rest);
  const { youtube: _yt, ...week } = s;
  return JSON.stringify({ ...week, top: strip(s.top ?? []), derived: d });
}

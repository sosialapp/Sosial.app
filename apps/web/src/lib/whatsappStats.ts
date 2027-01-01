/** WhatsApp stats (p373): what whatsapp_stats gives, and how it reads. */

export type StatDays = 7 | 30 | 90;
export const STAT_DAYS: StatDays[] = [7, 30, 90];
export const readDays = (v: unknown): StatDays => STAT_DAYS.find((d) => String(d) === v) ?? 30;

export interface StatTotals {
  /** Messages from customers, by the team, and automatic ones. */
  in: number;
  out: number;
  auto: number;
  failed: number;
  delivered: number;
  read: number;
  /** Chats where a customer wrote, and the ones that are new. */
  chats: number;
  fresh: number;
  /** The middle reply time in seconds, over this many replies. */
  reply: number | null;
  replies: number;
  /** Asked for a person. */
  person: number;
  free: number;
  charged: number;
  cost: number;
}
export interface StatDay { day: string; in: number; out: number; auto: number }
export interface WhatsappStats {
  id: string;
  days: StatDays;
  zone: string;
  currency: string;
  /** The number was in use during all of the period before, so the two compare. */
  full: boolean;
  any: boolean;
  now: StatTotals;
  before: StatTotals;
  waiting: number;
  oldest: string | null;
  list: StatDay[];
  hours: number[];
}

export interface Bar extends StatDay { key: string; label: string; long: string }

const date = (day: string, o: Intl.DateTimeFormatOptions) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { ...o, timeZone: 'UTC' });

/** One bar a day; 90 days become weeks, counted back from today. */
export function barsOf(list: StatDay[]): Bar[] {
  const short = (d: string) => date(d, { day: 'numeric', month: 'short' });
  if (list.length <= 31) return list.map((d) => ({ ...d, key: d.day, label: short(d.day), long: date(d.day, { weekday: 'long', day: 'numeric', month: 'long' }) }));
  const out: Bar[] = [];
  for (let end = list.length; end > 0; end -= 7) {
    const week = list.slice(Math.max(0, end - 7), end);
    const sum = (k: 'in' | 'out' | 'auto') => week.reduce((n, d) => n + d[k], 0);
    const [a, b] = [week[0].day, week[week.length - 1].day];
    out.unshift({ day: a, key: a, label: short(a), long: a === b ? short(a) : `${short(a)} to ${short(b)}`, in: sum('in'), out: sum('out'), auto: sum('auto') });
  }
  return out;
}

/** The top of the axis: a round number that halves evenly. */
export function niceMax(n: number): number {
  if (n <= 2) return 2;
  const p = 10 ** Math.floor(Math.log10(n));
  for (const s of [1, 2, 4, 6, 8, 10]) if (s * p >= n && (s * p) % 2 === 0) return s * p;
  return 10 * p;
}

export function timeText(secs: number): string {
  if (secs < 60) return 'under 1 min';
  const min = Math.round(secs / 60);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
  const all = Math.round(min / 60);
  const d = Math.floor(all / 24);
  return `${d} ${d === 1 ? 'day' : 'days'}${all % 24 ? ` ${all % 24} h` : ''}`;
}

/** "12 more than the 30 days before". Null when there is nothing fair to compare with. */
export function changeText(s: Pick<WhatsappStats, 'full' | 'days'>, now: number, before: number): string | null {
  if (!s.full) return null;
  const than = `the ${s.days} days before`;
  if (now === before) return `Same as ${than}`;
  return `${Math.abs(now - before).toLocaleString('en')} ${now > before ? 'more' : 'fewer'} than ${than}`;
}

export function replyChange(s: Pick<WhatsappStats, 'full' | 'days' | 'now' | 'before'>): string | null {
  const [a, b] = [s.now.reply, s.before.reply];
  if (!s.full || a === null || b === null) return null;
  const gap = Math.abs(a - b);
  if (gap < 60) return `Same as the ${s.days} days before`;
  return `${timeText(gap)} ${a < b ? 'faster' : 'slower'} than the ${s.days} days before`;
}

export const share = (part: number, whole: number): number => (whole > 0 ? Math.round((part / whole) * 100) : 0);

export const hourText = (h: number): string => `${h % 12 || 12} ${h % 24 < 12 ? 'am' : 'pm'}`;

/** The two hours in a row with the most messages. */
export function busiest(hours: number[]): string | null {
  if (!hours.some(Boolean)) return null;
  let best = 0;
  const two = (h: number) => hours[h] + hours[(h + 1) % 24];
  for (let h = 1; h < 24; h++) if (two(h) > two(best)) best = h;
  // One busy hour on its own: start with it, not with the empty one before.
  if (hours[best] === 0) best = (best + 1) % 24;
  return `${hourText(best)} to ${hourText((best + 2) % 24)}`;
}

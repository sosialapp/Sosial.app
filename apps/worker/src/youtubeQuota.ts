/**
 * YouTube's daily allowance is one pot for the whole Google project: every
 * customer's comment checks, stats, new connections and post tools draw on it.
 * Background reads used to empty it by the evening, and until midnight Pacific
 * nobody could connect a channel ("Google hid the channel", 2026-12-29).
 *
 * So background reads may only use a share of the day. The rest stays free for
 * people who are connecting an account or answering a comment. Once Google
 * itself says the day is used up, every YouTube background read waits for the
 * reset. Channels on a customer's own Google app have their own allowance and
 * are never counted here.
 *
 * Counted per process. A restart assumes the day so far was spent evenly, which
 * is how the schedulers spread these reads.
 */
import { env } from './env';

const DAY_MS = 24 * 60 * 60_000;
/** Background reads may use this part of the day's allowance. */
export const BACKGROUND_SHARE = 0.7;

export function dailyQuota(): number {
  const v = Number(env('YT_DAILY_QUOTA'));
  return Number.isFinite(v) && v > 0 ? v : 10_000;
}

const clock = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles',
  hourCycle: 'h23',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

/** Milliseconds since midnight Pacific, when Google starts a new day. */
function sinceReset(now: number): number {
  const part = (type: string) => Number(clock.formatToParts(now).find((p) => p.type === type)?.value ?? 0);
  return (part('hour') * 3600 + part('minute') * 60 + part('second')) * 1000 + (now % 1000);
}

/** Epoch ms of the next midnight Pacific. */
export function quotaResetAt(now = Date.now()): number {
  return now + DAY_MS - sinceReset(now);
}

/** One read of the YouTube Data API (each costs 1 unit). */
export function isYoutubeCall(url: string | undefined): boolean {
  return !!url && url.startsWith('https://www.googleapis.com/youtube/v3/');
}

/** Google's "the day is used up", not its short per-minute limit. */
export function isDailyQuotaError(body: any): boolean {
  const errors = body?.error?.errors;
  if (Array.isArray(errors) && errors.length) {
    return errors.some((e: any) => e?.reason === 'quotaExceeded' || e?.reason === 'dailyLimitExceeded');
  }
  return /exceeded your .*quota/i.test(String(body?.error?.message ?? ''));
}

export class YoutubeBudget {
  private used: number | null = null;
  private resetAt = 0;
  private exhausted = false;

  private roll(now: number): void {
    if (this.used !== null && now < this.resetAt) return;
    this.used = this.used === null ? Math.round(this.cap * (sinceReset(now) / DAY_MS)) : 0;
    this.resetAt = quotaResetAt(now);
    this.exhausted = false;
  }

  get cap(): number {
    return Math.round(dailyQuota() * BACKGROUND_SHARE);
  }

  spend(units: number, exhausted: boolean, now = Date.now()): void {
    this.roll(now);
    this.used = (this.used ?? 0) + units;
    if (exhausted) this.exhausted = true;
  }

  /** Until when a background read must wait, or null. A refresh someone asked
   *  for may use the reserved part, but not an empty pot. */
  heldUntil(onDemand: boolean, now = Date.now()): number | null {
    this.roll(now);
    if (this.exhausted) return this.resetAt;
    return !onDemand && (this.used ?? 0) >= this.cap ? this.resetAt : null;
  }
}

export const youtubeBudget = new YoutubeBudget();

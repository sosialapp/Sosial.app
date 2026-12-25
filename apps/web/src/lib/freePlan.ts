/**
 * The tighter Free plan for new sign-ups (migration p324): a monthly post
 * limit, basic analytics and no AI threads or per-channel adapting. The
 * database decides who it covers (public.free_plan_status); older accounts,
 * trials and paid plans answer `active: false` and nothing is locked.
 */
export interface FreePlanStatus {
  active: boolean;
  limit: number;
  used: number;
  /** First day of the next month, YYYY-MM-DD (UTC). */
  resetsOn: string;
}

/** Posts a new Free account may publish in a calendar month. The database holds the real number. */
export const FREE_POSTS_PER_MONTH = 20;
/** How far back Free analytics reach. */
export const FREE_ANALYTICS_DAYS = 7;

export const NO_FREE_LIMITS: FreePlanStatus = { active: false, limit: 0, used: 0, resetsOn: '' };

/** Anything that is not a clear "active" answer means no limits are shown. */
export function parseFreePlan(v: unknown): FreePlanStatus {
  const o = v as Partial<FreePlanStatus> | null;
  if (!o || typeof o !== 'object' || o.active !== true) return NO_FREE_LIMITS;
  if (typeof o.limit !== 'number' || typeof o.used !== 'number' || !(o.limit > 0)) return NO_FREE_LIMITS;
  return { active: true, limit: o.limit, used: Math.max(0, o.used), resetsOn: typeof o.resetsOn === 'string' ? o.resetsOn : '' };
}

/** 'ok' at first, 'near' from three quarters of the limit, 'full' at it. */
export function freePlanStage(s: FreePlanStatus): 'ok' | 'near' | 'full' {
  if (s.used >= s.limit) return 'full';
  return s.used >= s.limit * 0.75 ? 'near' : 'ok';
}

/** "1 January" in the reader's language, from the UTC date. */
export function resetLabel(resetsOn: string, locale?: string): string {
  const d = new Date(`${resetsOn}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(locale, { day: 'numeric', month: 'long', timeZone: 'UTC' });
}

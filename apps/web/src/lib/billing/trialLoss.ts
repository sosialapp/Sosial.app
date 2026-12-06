import { PLANS, type PlanKey } from '@/lib/billing/plans';

/**
 * What an owner loses when a trial ends and the workspace drops back to Free,
 * read from the price book so it can never promise something the plan does
 * not give. Each line is an i18n key plus values (lsChannels, lsScheduled,
 * lsAi, lsAiUnlimited, lsWatermark, lsSeats), most valuable first.
 */
export type LossLine = { key: string; vars: Record<string, string | number> };

export function trialLosses(plan: PlanKey, max = 3): LossLine[] {
  const paid = PLANS[plan]?.limits;
  const free = PLANS.free.limits;
  if (!paid || plan === 'free') return [];
  const out: LossLine[] = [];
  if (paid.scheduledPostsPerChannel === null && free.scheduledPostsPerChannel !== null) {
    out.push({ key: 'lsScheduled', vars: { free: free.scheduledPostsPerChannel } });
  }
  if (paid.aiCredits === null) out.push({ key: 'lsAiUnlimited', vars: { free: free.aiCredits ?? 0 } });
  else if (free.aiCredits !== null && paid.aiCredits > free.aiCredits) out.push({ key: 'lsAi', vars: { n: paid.aiCredits, free: free.aiCredits } });
  if (!paid.watermarkRequired && free.watermarkRequired) out.push({ key: 'lsWatermark', vars: {} });
  if (paid.channels === null || (free.channels !== null && paid.channels > free.channels)) {
    out.push({ key: 'lsChannels', vars: { n: paid.channels ?? '∞', free: free.channels ?? 0 } });
  }
  if (paid.users === null || (free.users !== null && paid.users > 1)) out.push({ key: 'lsSeats', vars: { n: paid.users ?? '∞' } });
  return out.slice(0, max);
}

/** Whole days left until `end` (rounded up), never negative. */
export function daysLeft(end: string | null | undefined, now = Date.now()): number | null {
  if (!end) return null;
  const t = Date.parse(end);
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.ceil((t - now) / 86_400_000));
}

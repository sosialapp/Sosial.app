/**
 * Zap limits and X credit units (docs/zap-plan.md, p264).
 *
 * Hidden until launch: nothing on pricing or billing reads this yet. The
 * numbers mirror plan_limits in migration p264; limits.test.ts keeps them in
 * step. null = unlimited (Ultimate, self-hosted).
 */
import type { PlanKey } from '@/lib/billing/plans';

export type ZapKind = 'post' | 'reply' | 'conversation' | 'dm';

export interface ZapLimits {
  /** posts Zap writes and schedules a month */
  posts: number | null;
  /** comment replies a month */
  replies: number | null;
  /** DM conversations Zap handles (sales, bookings, support) a month */
  conversations: number | null;
  /** DMs Zap starts or sends a month */
  dms: number | null;
  /** included X API credit a month, in micro-dollars of what X bills */
  xCreditMicros: number | null;
}

export const ZAP_LIMITS: Record<PlanKey, ZapLimits> = {
  free: { posts: 0, replies: 0, conversations: 0, dms: 0, xCreditMicros: 0 },
  solo: { posts: 90, replies: 1500, conversations: 300, dms: 200, xCreditMicros: 3_000_000 },
  team: { posts: 450, replies: 7500, conversations: 1500, dms: 1000, xCreditMicros: 8_000_000 },
  business: { posts: 2000, replies: 30000, conversations: 6000, dms: 5000, xCreditMicros: 20_000_000 },
  ultimate: { posts: null, replies: null, conversations: null, dms: null, xCreditMicros: null },
};

/** What one X API call costs us, in micro-dollars (X pay-per-use rates;
 *  check against the X developer console before X credits go live). */
export const X_COST_MICROS = {
  post: 15_000,
  linkPost: 200_000,
  read: 5_000,
} as const;
export type XAction = keyof typeof X_COST_MICROS;

/** Top-ups: $5 minimum, sold at about 1.4x what X charges us. */
export const X_TOPUP_MIN_USD = 5;
export const X_TOPUP_MARKUP = 1.4;

/** X credit a top-up of `usd` buys, in micros. */
export function xTopupMicros(usd: number): number {
  if (!Number.isFinite(usd) || usd < X_TOPUP_MIN_USD) return 0;
  return Math.floor((usd * 1_000_000) / X_TOPUP_MARKUP);
}

/** How users see X credit: plain posts left. null = unlimited. */
export function xPostsLeft(micros: number | null): number | null {
  if (micros === null) return null;
  return Math.max(0, Math.floor(micros / X_COST_MICROS.post));
}

/** Plans that include Zap come from zap_config (p304; admin switch, Ultimate
 *  always). While only Ultimate is listed, the Solo, Team and Business
 *  allowances above stay unused. */
export function zapIncluded(plan: PlanKey, plans: readonly string[] = ['ultimate']): boolean {
  return plan === 'ultimate' || plans.includes(plan);
}

/** What zap_status() returns (p264). */
export interface ZapStatus {
  /** On the beta list and on Ultimate (p302). */
  enabled: boolean;
  /** On the beta list (zap_access). */
  beta?: boolean;
  /** The owner's plan includes Zap (p304; was "is on Ultimate"). */
  ultimate?: boolean;
  plan_ok?: boolean;
  /** Stage open, or on the beta list (p304). */
  visible?: boolean;
  /** Plans that include Zap right now. */
  plans?: string[];
  stage?: 'beta' | 'open';
  /** On a Stripe trial: Zap asks before every send until the first payment. */
  trial?: boolean;
  /** May see Zap but the plan doesn't include it: the free preview. */
  preview?: boolean;
  preview_cap?: number;
  preview_used?: number;
  plan: PlanKey;
  month: string;
  limits: Record<'posts' | 'replies' | 'conversations' | 'dms', number | null>;
  used: Record<'posts' | 'replies' | 'conversations' | 'dms' | 'cost_micros', number>;
  x: {
    month: string;
    included_limit: number | null;
    included_used: number;
    included_left: number | null;
    topup_left: number;
    left: number | null;
  };
}

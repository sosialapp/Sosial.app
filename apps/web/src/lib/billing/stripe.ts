import 'server-only';
import Stripe from 'stripe';
import { type BillingInterval, type PlanKey, isBillingInterval, isPlanKey } from './plans';

/**
 * Stripe integration boundary. The ONLY place that maps between our canonical
 * plan/interval pair and Stripe Price IDs.
 *
 * - The application speaks plan + billingInterval (monthly | annual).
 * - Stripe speaks price IDs. Mapping lives in env: one Price ID per
 *   plan+interval pair (6 prices), set as STRIPE_PRICE_<PLAN>_<INTERVAL>.
 * - The interval is NEVER inferred from the amount. The webhook resolves
 *   plan + interval by looking the Price ID up in this map.
 *
 * Required env:
 *   STRIPE_SECRET_KEY
 *   STRIPE_WEBHOOK_SECRET
 *   STRIPE_PRICE_SOLO_MONTHLY     STRIPE_PRICE_SOLO_ANNUAL
 *   STRIPE_PRICE_TEAM_MONTHLY     STRIPE_PRICE_TEAM_ANNUAL
 *   STRIPE_PRICE_BUSINESS_MONTHLY STRIPE_PRICE_BUSINESS_ANNUAL
 *   STRIPE_PRICE_ULTIMATE_LIFETIME  ($1 one-time price for the lifetime plan)
 *
 * Ultimate breaks the subscription mold on purpose: a single mode=payment
 * Checkout for a fixed $1 one-time Price. No interval, no renewal, no
 * proration, the webhook grants status='lifetime' on payment.
 */

let client: Stripe | null = null;

export function stripeConfigured(): boolean {
  return !!process.env.STRIPE_SECRET_KEY;
}

export function pricesConfigured(): boolean {
  return (
    stripeConfigured() &&
    !!priceIdFor('solo', 'monthly') &&
    !!priceIdFor('solo', 'annual') &&
    !!priceIdFor('team', 'monthly') &&
    !!priceIdFor('team', 'annual') &&
    !!priceIdFor('business', 'monthly') &&
    !!priceIdFor('business', 'annual')
  );
}

export function stripe(): Stripe {
  if (!process.env.STRIPE_SECRET_KEY) {
    throw new Error('Stripe is not configured, set STRIPE_SECRET_KEY.');
  }
  if (!client) client = new Stripe(process.env.STRIPE_SECRET_KEY);
  return client;
}

/** Canonical price book → Stripe Price ID (server-side lookup, never the browser's). */
export function priceIdFor(plan: Exclude<PlanKey, 'free'>, interval: BillingInterval): string | undefined {
  const env =
    process.env[
      `STRIPE_PRICE_${plan.toUpperCase()}_${interval === 'monthly' ? 'MONTHLY' : 'ANNUAL'}`
    ];
  return env && env.length > 0 ? env : undefined;
}

/** Stripe Price ID → canonical plan + interval. Unknown price → null. */
export function resolveFromPriceId(
  priceId: string | null | undefined,
): { plan: Exclude<PlanKey, 'free' | 'ultimate'>; interval: BillingInterval } | null {
  if (!priceId) return null;
  for (const plan of ['solo', 'team', 'business'] as const) {
    for (const interval of ['monthly', 'annual'] as const) {
      if (priceIdFor(plan, interval) === priceId) return { plan, interval };
    }
  }
  return null;
}

/**
 * Validate a client-supplied selection against the canonical config and
 * return the server-determined Price ID. Free has no checkout.
 */
export function checkoutPriceId(
  plan: unknown,
  interval: unknown,
): { priceId: string; plan: Exclude<PlanKey, 'free'>; interval: BillingInterval } | null {
  if (!isPlanKey(plan) || plan === 'free') return null;
  if (!isBillingInterval(interval)) return null;
  const priceId = priceIdFor(plan, interval);
  if (!priceId) return null;
  return { priceId, plan, interval };
}

function unixSeconds(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function isoFromSeconds(value: number | null): string | null {
  return value === null ? null : new Date(value * 1000).toISOString();
}

/**
 * Period window of a Stripe subscription, normalized to ISO strings.
 *
 * Newer Stripe API versions move current_period_start / current_period_end
 * from the subscription onto each subscription item. Trials also carry their
 * authoritative window in trial_start / trial_end. Read all three shapes so
 * trialing rows keep their expiry date and can fall back to Free when the
 * trial ends.
 */
export function subscriptionPeriod(sub: Stripe.Subscription): {
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
} {
  const raw = sub as unknown as {
    current_period_start?: number;
    current_period_end?: number;
  };
  const items = sub.items?.data ?? [];
  const itemStarts = items
    .map((item) => unixSeconds(item.current_period_start))
    .filter((value): value is number => value !== null);
  const itemEnds = items
    .map((item) => unixSeconds(item.current_period_end))
    .filter((value): value is number => value !== null);

  const trialStart = unixSeconds(sub.trial_start);
  const trialEnd = unixSeconds(sub.trial_end);

  let start =
    unixSeconds(raw.current_period_start) ??
    (itemStarts.length ? Math.min(...itemStarts) : null);
  let end =
    unixSeconds(raw.current_period_end) ??
    (itemEnds.length ? Math.max(...itemEnds) : null);

  if (sub.status === 'trialing') {
    start = trialStart ?? start;
    end = trialEnd ?? end;
  }
  if (start === null) start = trialStart;

  return {
    currentPeriodStart: isoFromSeconds(start),
    currentPeriodEnd: isoFromSeconds(end),
  };
}

/** The price object on a subscription that drives the renewal. */
export function primaryPriceId(sub: Stripe.Subscription): string | null {
  const item = sub.items?.data?.[0];
  const price = item?.price;
  if (!price) return null;
  return typeof price === 'string' ? price : price.id;
}

/** True when the plan on this subscription is one we sell. */
export function isKnownPlan(plan: string | null | undefined): plan is Exclude<PlanKey, 'free'> {
  return plan === 'solo' || plan === 'team' || plan === 'business' || plan === 'ultimate';
}

export const PAID_PLANS = ['solo', 'team', 'business', 'ultimate'] as const;

/** One-time $1 Price for the Ultimate lifetime plan (server-side, never the browser's). */
export function ultimatePriceId(): string | undefined {
  const env = process.env['STRIPE_PRICE_ULTIMATE_LIFETIME'];
  return env && env.length > 0 ? env : undefined;
}

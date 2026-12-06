import 'server-only';
import type Stripe from 'stripe';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { resolveFromPriceId, primaryPriceId, subscriptionPeriod } from '@/lib/billing/stripe';
import { isPlanKey, isBillingInterval, type BillingInterval, type PlanKey } from '@/lib/billing/plans';

/**
 * Writes a workspace's subscriptions row from a live Stripe subscription.
 * Shared by the webhook (the source of truth) and /trial/start, which writes
 * the row right away so the new trial shows before the webhook arrives. Both
 * write the same full state, so whichever lands second changes nothing.
 */

const TERMINAL = new Set(['canceled', 'unpaid', 'incomplete_expired']);

async function resolveWorkspaceId(
  sub: Stripe.Subscription,
  fallbackWorkspaceId: string | null,
): Promise<string | null> {
  const meta = sub.metadata?.workspace_id;
  if (meta) return meta;
  if (fallbackWorkspaceId) return fallbackWorkspaceId;

  const admin = supabaseAdmin();
  const customerId = typeof sub.customer === 'string' ? sub.customer : sub.customer.id;
  const bySub = await admin
    .from('subscriptions')
    .select('workspace_id')
    .eq('stripe_subscription_id', sub.id)
    .maybeSingle();
  if (bySub.data?.workspace_id) return bySub.data.workspace_id;
  const byCust = await admin
    .from('subscriptions')
    .select('workspace_id')
    .eq('stripe_customer_id', customerId)
    .maybeSingle();
  return byCust.data?.workspace_id ?? null;
}

/** Upsert the subscription row from the live Stripe subscription object. */
export async function syncSubscription(sub: Stripe.Subscription, fallbackWorkspaceId: string | null) {
  const admin = supabaseAdmin();
  const workspaceId = await resolveWorkspaceId(sub, fallbackWorkspaceId);
  if (!workspaceId) return; // not ours / unattributable, ignore

  const priceId = primaryPriceId(sub);
  const resolved = resolveFromPriceId(priceId);
  const period = subscriptionPeriod(sub);

  // Plan + interval come from the PRICE (Stripe data). Our own checkout
  // metadata is only a fallback for legacy/unknown prices, still
  // server-side data, never anything the browser sent.
  const metaPlan = sub.metadata?.plan;
  const metaInterval = sub.metadata?.interval;
  const plan: PlanKey =
    resolved?.plan ??
    (isPlanKey(metaPlan) && metaPlan !== 'free' ? metaPlan : 'free');
  const interval: BillingInterval | null =
    resolved?.interval ?? (isBillingInterval(metaInterval) ? metaInterval : null);

  const inactive = TERMINAL.has(sub.status) || sub.status === 'incomplete';

  // Keep the first trial's start on the row: it survives the trial ending, so
  // the checkout can refuse a second free trial for the same owner.
  const trialStarted = typeof sub.trial_start === 'number' ? new Date(sub.trial_start * 1000).toISOString() : null;

  await admin.from('subscriptions').upsert(
    {
      workspace_id: workspaceId,
      plan: inactive ? 'free' : plan,
      billing_interval: inactive ? null : interval,
      status: sub.status,
      stripe_customer_id: typeof sub.customer === 'string' ? sub.customer : sub.customer.id,
      stripe_subscription_id: sub.id,
      stripe_price_id: inactive ? null : priceId,
      current_period_start: period.currentPeriodStart,
      current_period_end: period.currentPeriodEnd,
      cancel_at_period_end: !!sub.cancel_at_period_end && !inactive,
      ...(trialStarted ? { trial_started_at: trialStarted } : {}),
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'workspace_id' },
  );
}

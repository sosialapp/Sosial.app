import 'server-only';
import type Stripe from 'stripe';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { resolveFromPriceId, primaryPriceId, subscriptionPeriod, stripe } from '@/lib/billing/stripe';
import { isPlanKey, isBillingInterval, type BillingInterval, type PlanKey } from '@/lib/billing/plans';
import { graceEnd, openInvoices } from '@/lib/billing/pastDue';
import { claimOwnerTrial } from '@/lib/billing/trial';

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
export async function syncSubscription(event: Stripe.Subscription, fallbackWorkspaceId: string | null) {
  const admin = supabaseAdmin();
  // Past due shortens access, so never act on a late event: ask Stripe for the
  // state now, in case the customer has paid since.
  const sub = event.status === 'past_due' ? await stripe().subscriptions.retrieve(event.id) : event;
  const workspaceId = await resolveWorkspaceId(sub, fallbackWorkspaceId);
  if (!workspaceId) return; // not ours / unattributable, ignore

  const priceId = primaryPriceId(sub);
  const resolved = resolveFromPriceId(priceId);
  const period = subscriptionPeriod(sub);
  // A failed payment keeps the plan for 3 days, not for the unpaid period. The
  // cutoff goes in current_period_end, which every plan check already obeys
  // (web, app and owner_plan() in the database).
  if (sub.status === 'past_due') period.currentPeriodEnd = graceEnd(await openInvoices(sub.id), period);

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

  const periodEnded = !!period.currentPeriodEnd && new Date(period.currentPeriodEnd).getTime() <= Date.now();
  const expiredTrial = sub.status === 'trialing' && periodEnded;
  const inactive = TERMINAL.has(sub.status) || sub.status === 'incomplete' || expiredTrial;

  // Keep the first trial's start on the row and permanently on the owner's
  // history record: it survives the trial ending, cancellation and subscription
  // replacement, so a second free trial is refused forever.
  const trialStarted = typeof sub.trial_start === 'number' ? new Date(sub.trial_start * 1000).toISOString() : null;
  if (trialStarted) {
    const claimed = await claimOwnerTrial(workspaceId, plan, 'stripe');
    if (!claimed && sub.status === 'trialing') {
      const { data: existing } = await admin
        .from('subscriptions')
        .select('stripe_subscription_id')
        .eq('workspace_id', workspaceId)
        .maybeSingle();
      const existingSubId = (existing as { stripe_subscription_id?: string | null } | null)?.stripe_subscription_id ?? null;
      if (existingSubId && existingSubId !== sub.id) {
        // Another subscription already owns this owner's one trial. Cancel the
        // duplicate so two concurrent checkouts cannot both run free trials.
        try {
          await stripe().subscriptions.cancel(sub.id);
        } catch (e) {
          console.error('[trial] duplicate trial cancel failed:', e instanceof Error ? e.message : e);
        }
        return;
      }
    }
  }

  await admin.from('subscriptions').upsert(
    {
      workspace_id: workspaceId,
      plan: inactive ? 'free' : plan,
      billing_interval: inactive ? null : interval,
      status: expiredTrial ? 'canceled' : sub.status,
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

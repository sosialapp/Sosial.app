import { NextResponse } from 'next/server';
import { getWorkspaceContext } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { BILLING_FORBIDDEN } from '@/lib/billing/access';
import { callerCanManageBilling } from '@/lib/billing/accessServer';
import { livePlaySubscription } from '@/lib/billing/play';
import { checkoutPriceId, pricesConfigured, stripe, ultimatePriceId } from '@/lib/billing/stripe';
import { trialAvailable, TRIAL_DAYS } from '@/lib/billing/trial';
import { publicOrigin } from '@/lib/site';

export const runtime = 'nodejs';

/**
 * The single entry point for "user picked plan X on interval Y".
 *
 * Server-side only: the browser's plan/interval are validated against the
 * canonical config and the Stripe Price ID is resolved HERE, the client can
 * never submit a price, amount or an interval swap. A user with an existing
 * Stripe subscription gets that ONE subscription updated in place (prorated),
 * so upgrades, downgrades and monthly↔annual switches never create a second
 * subscription. Without a subscription, a Stripe Checkout session is created.
 */
/**
 * Ultimate lifetime purchase: a single $1 one-time Stripe Checkout
 * (mode=payment, no subscription, no renewal). The webhook grants
 * status='lifetime' on payment. Admins only; the profile plan cards and
 * this gate enforce the same rule, and the offer never appears on public
 * pricing. Refuses when Ultimate is already active or a paid subscription
 * is live (cancel that first, lifetime and subscriptions don't mix).
 */
async function ultimateCheckout(
  ctx: NonNullable<Awaited<ReturnType<typeof getWorkspaceContext>>>,
  req: Request,
) {
  if (!(await callerCanManageBilling(ctx))) {
    return NextResponse.json(
      { error: BILLING_FORBIDDEN },
      { status: 403 },
    );
  }
  const priceId = ultimatePriceId();
  if (!priceId) {
    return NextResponse.json(
      { error: 'Billing is not configured yet, the Ultimate price ID is missing.' },
      { status: 503 },
    );
  }

  const admin = supabaseAdmin();
  const { data: sub } = await admin
    .from('subscriptions')
    .select('plan, status, stripe_customer_id, stripe_subscription_id')
    .eq('workspace_id', ctx.workspace.id)
    .maybeSingle();
  if (sub?.plan === 'ultimate' && sub?.status === 'lifetime') {
    return NextResponse.json({ error: 'Ultimate is already active on this workspace.' }, { status: 400 });
  }
  if (
    sub?.stripe_subscription_id &&
    ['active', 'trialing', 'past_due'].includes(sub.status ?? '')
  ) {
    return NextResponse.json(
      { error: 'Cancel your current subscription first, lifetime and subscriptions don’t mix.' },
      { status: 400 },
    );
  }

  const origin = req.headers.get('origin') ?? publicOrigin(req);
  try {
    const s = stripe();
    let customerId = sub?.stripe_customer_id ?? null;
    if (!customerId) {
      const customer = await s.customers.create({
        email: ctx.user.email ?? undefined,
        metadata: { workspace_id: ctx.workspace.id },
      });
      customerId = customer.id;
      await admin
        .from('subscriptions')
        .upsert(
          { workspace_id: ctx.workspace.id, stripe_customer_id: customerId },
          { onConflict: 'workspace_id' },
        );
    }
    const session = await s.checkout.sessions.create({
      mode: 'payment',
      customer: customerId,
      line_items: [{ price: priceId, quantity: 1 }],
      client_reference_id: ctx.workspace.id,
      metadata: { workspace_id: ctx.workspace.id, plan: 'ultimate', lifetime: 'true' },
      allow_promotion_codes: false,
      success_url: `${origin}/billing?checkout=success`,
      cancel_url: `${origin}/billing?checkout=cancelled`,
    });
    return NextResponse.json({ mode: 'checkout', url: session.url });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Stripe request failed.' },
      { status: 502 },
    );
  }
}

export async function POST(req: Request) {
  // Nothing in this route may fail with an empty body, the client only
  // parses JSON, so every crash becomes a readable message instead of
  // "Unexpected end of JSON input".
  try {
  const ctx = await getWorkspaceContext();
  if (!ctx) return NextResponse.json({ error: 'Sign in first.' }, { status: 401 });
  // A member could otherwise switch the workspace's live subscription (it is
  // updated in place) or start a checkout for it.
  if (!(await callerCanManageBilling(ctx))) {
    return NextResponse.json({ error: BILLING_FORBIDDEN }, { status: 403 });
  }

  let body: { plan?: unknown; interval?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Body must be JSON.' }, { status: 400 });
  }

  // Validate against the canonical config, never trust the browser.
  // Ultimate is a one-time $1 lifetime purchase (no interval, no proration).
  if (body.plan === 'ultimate') {
    return ultimateCheckout(ctx, req);
  }
  const selected = checkoutPriceId(body.plan, body.interval);
  if (!selected) {
    return NextResponse.json(
      { error: 'Unknown plan or billing interval.' },
      { status: 400 },
    );
  }
  if (!pricesConfigured()) {
    return NextResponse.json(
      { error: 'Billing is not configured yet, Stripe price IDs are missing.' },
      { status: 503 },
    );
  }

  // Billed by Google Play: Stripe has no subscription to touch for this workspace.
  if (await livePlaySubscription(ctx.workspace.id)) {
    return NextResponse.json(
      { error: 'This plan is billed by Google Play. Change or cancel it in Google Play → Subscriptions.' },
      { status: 409 },
    );
  }

  const admin = supabaseAdmin();
  const { data: sub } = await admin
    .from('subscriptions')
    .select('stripe_customer_id, stripe_subscription_id, status')
    .eq('workspace_id', ctx.workspace.id)
    .maybeSingle();

  const hasLiveSub =
    !!sub?.stripe_subscription_id &&
    ['active', 'trialing', 'past_due'].includes(sub.status ?? '');

  // First paid plan for this owner: seven days free, card optional. Stripe
  // cancels the trial at the end when no payment method was added. Owners who
  // trialed before (on any workspace they own) check out at the normal price;
  // an existing subscriber switching plans never gets a second trial either.
  const trialEligible = !hasLiveSub && (await trialAvailable(ctx.workspace.id));

  const origin = req.headers.get('origin') ?? publicOrigin(req);

  try {
    const s = stripe();

    // ---- Existing subscription: change it in place (ONE subscription) ----
    if (hasLiveSub && sub?.stripe_customer_id && sub.stripe_subscription_id) {
      const existing = await s.subscriptions.retrieve(sub.stripe_subscription_id);
      const item = existing.items.data[0];
      if (!item) throw new Error('Subscription has no items.');

      // Unpaid: switching now would credit time nobody paid for against the new
      // plan. The open invoice has to be paid first, then the plan can change.
      if (existing.status === 'past_due') {
        return NextResponse.json(
          { error: 'Your last payment failed. Pay the open invoice first, then change your plan.' },
          { status: 409 },
        );
      }

      const trialing = existing.status === 'trialing';

      await s.subscriptions.update(existing.id, {
        items: [{ id: item.id, price: selected.priceId }],
        // Stripe-standard proration: immediate change, unused time credited,
        // new price charged from now. Applies to upgrades, downgrades AND
        // monthly↔annual switches. Nothing is refunded; the invoice reflects
        // the difference.
        proration_behavior: 'create_prorations',
        // Switching interval restarts the billing anchor at the change date —
        // except mid-trial, where resetting the anchor would end the free
        // trial early. The trial keeps running and bills the new price at the
        // end, which is what the trial note promises.
        ...(trialing ? {} : { billing_cycle_anchor: 'now' as const }),
        cancel_at_period_end: false,
        metadata: {
          workspace_id: ctx.workspace.id,
          plan: selected.plan,
          interval: selected.interval,
        },
      });
      return NextResponse.json({ mode: 'updated' });
    }

    // ---- New subscription: Stripe Checkout ----
    // Trial history is recorded permanently only when Stripe actually creates
    // a trial subscription (webhook sync), so merely opening Checkout and
    // backing out does not consume the owner's one trial.
    const withTrial = trialEligible;
    let customerId = sub?.stripe_customer_id ?? null;
    if (!customerId) {
      const customer = await s.customers.create({
        email: ctx.user.email ?? undefined,
        metadata: { workspace_id: ctx.workspace.id },
      });
      customerId = customer.id;
      await admin
        .from('subscriptions')
        .upsert(
          { workspace_id: ctx.workspace.id, stripe_customer_id: customerId },
          { onConflict: 'workspace_id' },
        );
    }
    if (withTrial) {
      // Close any stale open Checkout sessions for this customer so two tabs
      // cannot both complete a free trial checkout.
      try {
        const open = await s.checkout.sessions.list({ customer: customerId, status: 'open', limit: 100 });
        for (const old of open.data) {
          if (old.mode === 'subscription' && old.id) {
            await s.checkout.sessions.expire(old.id).catch(() => {});
          }
        }
      } catch { /* best effort */ }
    }

    const session = await s.checkout.sessions.create({
      mode: 'subscription',
      customer: customerId,
      line_items: [{ price: selected.priceId, quantity: 1 }],
      client_reference_id: ctx.workspace.id,
      subscription_data: {
        metadata: {
          workspace_id: ctx.workspace.id,
          plan: selected.plan,
          interval: selected.interval,
        },
        ...(withTrial
          ? {
              trial_period_days: TRIAL_DAYS,
              trial_settings: { end_behavior: { missing_payment_method: 'cancel' as const } },
            }
          : {}),
      },
      // A Stripe free trial asks for a payment method up front.
      ...(withTrial ? { payment_method_collection: 'always' as const } : {}),
      metadata: {
        workspace_id: ctx.workspace.id,
        plan: selected.plan,
        interval: selected.interval,
      },
      // Let customers edit quantity? No, one flat subscription per workspace.
      allow_promotion_codes: true,
      success_url: `${origin}/billing?checkout=success`,
      cancel_url: `${origin}/billing?checkout=cancelled`,
    });

    return NextResponse.json({ mode: 'checkout', url: session.url });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Stripe request failed.' },
      { status: 502 },
    );
  }
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Billing request failed.' },
      { status: 500 },
    );
  }
}

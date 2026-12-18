import { NextResponse } from 'next/server';
import type Stripe from 'stripe';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { stripe, stripeConfigured, ultimatePriceId } from '@/lib/billing/stripe';
import { syncSubscription } from '@/lib/billing/stripeSync';
import {
  completeApiTopup,
  completeAutoTopupIntent,
  failApiTopup,
  failAutoTopupIntent,
  reverseApiTopup,
  stripeId,
} from '@/lib/apiPaygTopup';

export const runtime = 'nodejs';

/**
 * Stripe webhook sink. All subscription truth flows through here:
 *
 * - Signature-verified (STRIPE_WEBHOOK_SECRET); raw body required.
 * - Idempotent: event ids are recorded in billing_events; duplicates are
 *   acknowledged and skipped, so repeated deliveries never double-apply.
 * - Plan + billing interval are derived from the subscription's PRICE ID via
 *   the canonical map, never from the browser and never from the amount.
 * - Out-of-order-safe: every handler upserts the full current state of the
 *   subscription, so late-arriving stale events converge to the same row.
 * - Cancellation/expiry lands here as customer.subscription.deleted (or an
 *   inactive status) → plan falls back to Free. Content and connected
 *   channels are never touched.
 */

function bad(msg: string, status = 400) {
  return NextResponse.json({ error: msg }, { status });
}

async function claimEvent(eventId: string): Promise<boolean> {
  const admin = supabaseAdmin();
  const { error } = await admin.from('billing_events').insert({ event_id: eventId, type: '' });
  // Unique violation → duplicate delivery already handled.
  return !error;
}

async function releaseEvent(eventId: string) {
  const admin = supabaseAdmin();
  await admin.from('billing_events').delete().eq('event_id', eventId);
}

async function markType(eventId: string, type: string) {
  const admin = supabaseAdmin();
  await admin.from('billing_events').update({ type }).eq('event_id', eventId);
}

/**
 * A premium handle checkout (p194, /api/handles/checkout). Paid: the handle
 * becomes the workspace's and its page moves to it. If the sale can't be
 * completed (the checkout no longer holds the handle), the payment is
 * refunded in full, so nobody pays for a handle they didn't get.
 */
async function completeHandle(session: Stripe.Checkout.Session) {
  const m = session.metadata ?? {};
  const workspaceId = session.client_reference_id ?? m.workspace_id ?? null;
  if (!m.handle || !workspaceId || session.payment_status !== 'paid') return;
  const admin = supabaseAdmin();
  const { data, error } = await admin.rpc('premium_handle_complete', {
    p_session: session.id,
    p_handle: m.handle,
    p_workspace: workspaceId,
    p_page: m.page_id ?? null,
  });
  if (error) throw new Error(`premium_handle_complete: ${error.message}`);
  if (data === true) return;
  const pi = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id;
  if (pi) await stripe().refunds.create({ payment_intent: pi, reason: 'requested_by_customer', metadata: { kind: 'handle', handle: m.handle, why: 'not_held' } }, { idempotencyKey: `handle-refund:${session.id}` });
}

async function retrieveSubscription(id: string): Promise<Stripe.Subscription | null> {
  try {
    return await stripe().subscriptions.retrieve(id);
  } catch {
    return null;
  }
}

/**
 * Ultimate lifetime grant: a paid one-time $1 checkout becomes a perpetual
 * entitlement. No subscription exists, nothing renews, nothing can cancel -
 * status='lifetime' with no period end, enforced by workspace_plan().
 */
async function grantLifetime(workspaceId: string | null, customerId: string | null) {
  if (!workspaceId) return; // not ours / unattributable, ignore
  const admin = supabaseAdmin();
  await admin.from('subscriptions').upsert(
    {
      workspace_id: workspaceId,
      plan: 'ultimate',
      billing_interval: null,
      status: 'lifetime',
      stripe_customer_id: customerId,
      stripe_subscription_id: null,
      stripe_price_id: ultimatePriceId() ?? null,
      current_period_start: new Date().toISOString(),
      current_period_end: null,
      cancel_at_period_end: false,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'workspace_id' },
  );
}

export async function POST(req: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return bad('Webhook secret not configured.', 503);

  // stripe() throws when the API key is missing. Checked BEFORE verification so
  // a misconfigured deploy reports 503 instead of being caught below and
  // reported as 'Invalid signature' (which makes Stripe retry a non-existent
  // signature problem for days and hides the real cause in the dashboard).
  if (!stripeConfigured()) return bad('Stripe is not configured.', 503);

  const signature = req.headers.get('stripe-signature');
  if (!signature) return bad('Missing stripe-signature header.');

  const payload = await req.text();
  let event: Stripe.Event;
  try {
    event = stripe().webhooks.constructEvent(payload, signature, secret);
  } catch {
    return bad('Invalid signature.', 400);
  }

  if (!(await claimEvent(event.id))) {
    return NextResponse.json({ received: true, duplicate: true });
  }

  try {
    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded': {
        const session = event.data.object;
        if (session.metadata?.kind === 'handle') {
          await completeHandle(session);
          break;
        }
        if (session.metadata?.kind === 'api_topup') {
          await completeApiTopup(session);
          break;
        }
        if (event.type !== 'checkout.session.completed') break;
        const subId =
          typeof session.subscription === 'string'
            ? session.subscription
            : session.subscription?.id;
        if (subId) {
          const sub = await retrieveSubscription(subId);
          if (sub) await syncSubscription(sub, session.client_reference_id ?? session.metadata?.workspace_id ?? null);
        } else if (
          session.metadata?.plan === 'ultimate' &&
          session.metadata?.lifetime === 'true' &&
          session.payment_status === 'paid'
        ) {
          await grantLifetime(
            session.client_reference_id ?? session.metadata?.workspace_id ?? null,
            typeof session.customer === 'string' ? session.customer : session.customer?.id ?? null,
          );
        }
        break;
      }
      // A premium handle checkout that ran out or failed: free the handle again.
      case 'checkout.session.expired':
      case 'checkout.session.async_payment_failed': {
        const session = event.data.object;
        if (session.metadata?.kind === 'handle') await supabaseAdmin().rpc('premium_handle_release', { p_session: session.id });
        if (session.metadata?.kind === 'api_topup') {
          await failApiTopup(session, 'failed');
        }
        break;
      }
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted': {
        await syncSubscription(event.data.object, null);
        break;
      }
      case 'invoice.paid': {
        const invoice = event.data.object as Stripe.Invoice & { subscription?: string | { id: string } | null };
        const subId =
          typeof invoice.subscription === 'string' ? invoice.subscription : invoice.subscription?.id;
        if (subId) {
          const sub = await retrieveSubscription(subId);
          if (sub) await syncSubscription(sub, null);
        }
        break;
      }
      case 'invoice.payment_failed': {
        const invoice = event.data.object as Stripe.Invoice & { subscription?: string | { id: string } | null };
        const subId =
          typeof invoice.subscription === 'string' ? invoice.subscription : invoice.subscription?.id;
        if (subId) {
          const sub = await retrieveSubscription(subId);
          if (sub) await syncSubscription(sub, null);
        }
        break;
      }
      case 'payment_intent.succeeded': {
        await completeAutoTopupIntent(event.data.object as Stripe.PaymentIntent);
        break;
      }
      case 'payment_intent.payment_failed': {
        await failAutoTopupIntent(event.data.object as Stripe.PaymentIntent);
        break;
      }
      case 'charge.refunded': {
        const charge = event.data.object as Stripe.Charge;
        await reverseApiTopup(stripeId(charge.payment_intent), 'refunded');
        break;
      }
      case 'charge.dispute.created': {
        const dispute = event.data.object as Stripe.Dispute;
        await reverseApiTopup(stripeId(dispute.payment_intent), 'disputed');
        break;
      }
      default:
        // Unhandled types are fine, recorded and acknowledged.
        break;
    }
  } catch (e) {
    // Release the claim so Stripe's retry is not swallowed as a duplicate -
    // handlers are idempotent upserts, so re-application always converges.
    await releaseEvent(event.id).catch(() => {});
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Webhook handling failed.' },
      { status: 500 },
    );
  }

  await markType(event.id, event.type);
  return NextResponse.json({ received: true });
}

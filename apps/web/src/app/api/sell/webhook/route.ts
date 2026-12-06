import { NextResponse } from 'next/server';
import type Stripe from 'stripe';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { stripe, stripeConfigured } from '@/lib/billing/stripe';
import { recordOrder, recordRefund, syncAccount } from '@/lib/linkSellingServer';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/sell/webhook: Stripe Connect events, from sellers' accounts
 * (p200). A separate endpoint from the plans webhook, with its own signing
 * secret (STRIPE_CONNECT_WEBHOOK_SECRET), because Connect events come from
 * connected accounts.
 *
 *   account.updated                         seller can take payments yet?
 *   checkout.session.completed              a paid order (card payments)
 *   checkout.session.async_payment_succeeded  a paid order (bank methods that settle later)
 *   charge.refunded                         the order was refunded
 */
export async function POST(req: Request) {
  const secret = process.env.STRIPE_CONNECT_WEBHOOK_SECRET;
  if (!secret || !stripeConfigured()) return NextResponse.json({ error: 'Connect webhook not configured.' }, { status: 503 });
  const signature = req.headers.get('stripe-signature');
  if (!signature) return NextResponse.json({ error: 'Missing stripe-signature header.' }, { status: 400 });
  const payload = await req.text();
  let event: Stripe.Event;
  try {
    event = stripe().webhooks.constructEvent(payload, signature, secret);
  } catch {
    return NextResponse.json({ error: 'Invalid signature.' }, { status: 400 });
  }

  const admin = supabaseAdmin();
  const account = event.account;
  try {
    switch (event.type) {
      case 'account.updated':
        await syncAccount(admin, event.data.object);
        break;
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded':
        if (account) await recordOrder(admin, account, event.data.object);
        break;
      case 'charge.refunded':
        await recordRefund(admin, event.data.object);
        break;
      default:
        break;
    }
  } catch (e) {
    // Stripe retries a failed delivery; say what went wrong in the logs.
    console.error('[sell/webhook]', event.type, e);
    return NextResponse.json({ error: 'Could not record that event.' }, { status: 500 });
  }
  return NextResponse.json({ received: true });
}

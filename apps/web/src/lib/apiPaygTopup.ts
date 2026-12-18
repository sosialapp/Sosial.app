import 'server-only';
import type Stripe from 'stripe';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { stripe, stripeConfigured } from '@/lib/billing/stripe';

export function stripeId(value: string | { id: string } | null | undefined): string | null {
  if (!value) return null;
  return typeof value === 'string' ? value : value.id;
}

/** Save the card used for a manual top-up so auto top-up can charge it later. */
async function rememberTopupCard(
  session: Stripe.Checkout.Session,
  workspaceId: string,
): Promise<void> {
  if (!stripeConfigured()) return;
  const customerId = stripeId(session.customer);
  const piId = stripeId(session.payment_intent);
  if (!customerId || !piId) return;
  try {
    const pi = await stripe().paymentIntents.retrieve(piId);
    const pmId = stripeId(pi.payment_method);
    if (!pmId) return;
    await stripe().customers.update(customerId, {
      invoice_settings: { default_payment_method: pmId },
    });
    await supabaseAdmin()
      .from('api_wallets')
      .update({ auto_topup_payment_method_id: pmId })
      .eq('workspace_id', workspaceId);
  } catch {
    /* Card saving is best-effort; the top-up credit must still apply. */
  }
}

/** Credit a paid API wallet top-up once. Idempotent in the database RPC. */
export async function completeApiTopup(session: Stripe.Checkout.Session): Promise<void> {
  if (session.metadata?.kind !== 'api_topup') return;
  if (session.payment_status !== 'paid') return;
  const topupId = session.metadata.topup_id;
  if (!topupId) return;

  const admin = supabaseAdmin();
  const { data: topup, error: lookupErr } = await admin
    .from('api_topups')
    .select('workspace_id')
    .eq('id', topupId)
    .maybeSingle();
  if (lookupErr) throw new Error(`api_topup_lookup: ${lookupErr.message}`);
  if (!topup) throw new Error('api_topup_not_found');
  const workspaceId = (topup as { workspace_id: string }).workspace_id;
  const metadataWorkspace = session.metadata.workspace_id;
  if (metadataWorkspace && workspaceId !== metadataWorkspace) {
    throw new Error('api_topup_workspace_mismatch');
  }

  const { error } = await admin.rpc('api_wallet_topup', {
    p_topup_id: topupId,
    p_stripe_session: session.id,
    p_payment_intent: stripeId(session.payment_intent),
  });
  if (error) throw new Error(`api_wallet_topup: ${error.message}`);
  await rememberTopupCard(session, workspaceId);
}

/** Fallback credit path for an off-session auto top-up PaymentIntent. */
export async function completeAutoTopupIntent(pi: Stripe.PaymentIntent): Promise<void> {
  if (pi.metadata?.kind !== 'api_topup_auto') return;
  if (pi.status !== 'succeeded') return;
  const topupId = pi.metadata.topup_id;
  if (!topupId) return;
  const admin = supabaseAdmin();
  const { error } = await admin.rpc('api_wallet_topup', {
    p_topup_id: topupId,
    p_stripe_session: null,
    p_payment_intent: pi.id,
  });
  if (error) throw new Error(`api_wallet_topup: ${error.message}`);
  const { error: walletErr } = await admin
    .from('api_wallets')
    .update({ auto_topup_last_error: null })
    .eq('workspace_id', pi.metadata.workspace_id);
  if (walletErr) throw new Error(`api_wallet_auto_topup_clear: ${walletErr.message}`);
}

/** Record a failed off-session auto top-up PaymentIntent. */
export async function failAutoTopupIntent(pi: Stripe.PaymentIntent): Promise<void> {
  if (pi.metadata?.kind !== 'api_topup_auto') return;
  const topupId = pi.metadata.topup_id;
  const workspaceId = pi.metadata.workspace_id;
  const admin = supabaseAdmin();
  const message = String(
    pi.last_payment_error?.message ?? 'Automatic top-up payment failed. Update your card or top up manually.',
  ).slice(0, 300);
  if (topupId) {
    await admin
      .from('api_topups')
      .update({ status: 'failed' })
      .eq('id', topupId)
      .eq('status', 'pending');
  }
  if (workspaceId) {
    await admin
      .from('api_wallets')
      .update({ auto_topup_last_error: message })
      .eq('workspace_id', workspaceId);
  }
}

/** Close an unpaid checkout without touching an already-paid top-up. */
export async function failApiTopup(
  session: Stripe.Checkout.Session,
  status: 'expired' | 'failed',
): Promise<void> {
  if (session.metadata?.kind !== 'api_topup') return;
  const topupId = session.metadata.topup_id;
  if (!topupId) return;
  const { error } = await supabaseAdmin()
    .from('api_topups')
    .update({ status })
    .eq('id', topupId)
    .eq('status', 'pending');
  if (error) throw new Error(`api_topup_fail: ${error.message}`);
}

/** Freeze the wallet on a refund or chargeback for a wallet top-up. */
export async function reverseApiTopup(
  paymentIntent: string | null,
  status: 'refunded' | 'disputed',
): Promise<void> {
  if (!paymentIntent) return;
  const { error } = await supabaseAdmin().rpc('api_wallet_reverse_topup', {
    p_payment_intent: paymentIntent,
    p_status: status,
  });
  if (error) throw new Error(`api_wallet_reverse_topup: ${error.message}`);
}

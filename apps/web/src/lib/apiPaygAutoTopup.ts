import 'server-only';
import type Stripe from 'stripe';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { stripe, stripeConfigured } from '@/lib/billing/stripe';
import { parseStripeFeeConfig, quoteApiTopup } from '@/lib/apiPaygFees';
import { stripeId } from '@/lib/apiPaygTopup';

interface WalletClaim {
  ok?: boolean;
  code?: string;
  available_micros?: number;
  threshold_micros?: number;
  amount_micros?: number;
  payment_method_id?: string | null;
}

async function updateWalletError(workspaceId: string, message: string | null): Promise<void> {
  try {
    await supabaseAdmin()
      .from('api_wallets')
      .update({ auto_topup_last_error: message ? message.slice(0, 300) : null })
      .eq('workspace_id', workspaceId);
  } catch {
    /* best effort */
  }
}

async function resolveSavedPaymentMethod(
  workspaceId: string,
  customerId: string | null,
  walletPm: string | null | undefined,
): Promise<{ customerId: string; paymentMethodId: string } | null> {
  if (!customerId || !stripeConfigured()) return null;
  if (walletPm) return { customerId, paymentMethodId: walletPm };
  try {
    const customer = await stripe().customers.retrieve(customerId, {
      expand: ['invoice_settings.default_payment_method'],
    });
    if (customer.deleted) return null;
    const def = customer.invoice_settings?.default_payment_method;
    let pmId = stripeId(def);
    if (!pmId) {
      const list = await stripe().paymentMethods.list({ customer: customerId, type: 'card', limit: 1 });
      pmId = list.data[0]?.id ?? null;
    }
    if (!pmId) return null;
    await supabaseAdmin()
      .from('api_wallets')
      .update({ auto_topup_payment_method_id: pmId })
      .eq('workspace_id', workspaceId);
    return { customerId, paymentMethodId: pmId };
  } catch {
    return null;
  }
}

/** Return a saved card id if the workspace already has one, else null. */
export async function savedPaymentMethodForWorkspace(workspaceId: string): Promise<string | null> {
  const admin = supabaseAdmin();
  const { data: wallet } = await admin
    .from('api_wallets')
    .select('auto_topup_payment_method_id')
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  const existing = (wallet as { auto_topup_payment_method_id: string | null } | null)?.auto_topup_payment_method_id ?? null;
  if (existing) return existing;
  const { data: sub } = await admin
    .from('subscriptions')
    .select('stripe_customer_id')
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  const customerId = (sub as { stripe_customer_id: string | null } | null)?.stripe_customer_id ?? null;
  const resolved = await resolveSavedPaymentMethod(workspaceId, customerId, null);
  return resolved?.paymentMethodId ?? null;
}

export interface AutoTopupOutcome {
  ok: boolean;
  code?: string;
  topupId?: string;
  amountMicros?: number;
  error?: string;
}

/**
 * Trigger one off-session auto top-up when the available balance is at or
 * below the configured threshold. Safe to call after every metered call:
 * the database claim enforces the threshold, cooldown and spend caps.
 */
export async function maybeAutoTopup(workspaceId: string): Promise<AutoTopupOutcome> {
  if (!workspaceId || !stripeConfigured()) return { ok: false, code: 'stripe_unavailable' };
  const admin = supabaseAdmin();

  const { data: claimData, error: claimErr } = await admin.rpc('api_wallet_claim_auto_topup', {
    p_workspace_id: workspaceId,
  });
  if (claimErr) return { ok: false, code: 'claim_failed', error: claimErr.message };
  const claim = (Array.isArray(claimData) ? claimData[0] : claimData) as WalletClaim | null;
  if (!claim?.ok) return { ok: false, code: claim?.code ?? 'not_needed' };

  const amountMicros = Number(claim.amount_micros ?? 0);
  if (!Number.isFinite(amountMicros) || amountMicros <= 0) {
    await updateWalletError(workspaceId, 'Auto top-up amount is not configured.');
    return { ok: false, code: 'invalid_amount' };
  }
  const amountUsd = Math.round(amountMicros / 10_000) / 100;
  const feeConfig = parseStripeFeeConfig(
    process.env.STRIPE_FEE_PERCENT_BPS,
    process.env.STRIPE_FEE_FIXED_CENTS,
  );
  let quote;
  try {
    quote = quoteApiTopup(amountUsd, feeConfig);
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Could not price the auto top-up.';
    await updateWalletError(workspaceId, message);
    return { ok: false, code: 'invalid_amount', error: message };
  }

  const { data: sub } = await admin
    .from('subscriptions')
    .select('stripe_customer_id')
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  const customerId = (sub as { stripe_customer_id: string | null } | null)?.stripe_customer_id ?? null;
  const saved = await resolveSavedPaymentMethod(workspaceId, customerId, claim.payment_method_id);
  if (!saved) {
    const message = 'No saved card for auto top-up. Make a manual top-up first to save a card.';
    await updateWalletError(workspaceId, message);
    return { ok: false, code: 'card_required', error: message };
  }

  const { data: topupRow, error: insertErr } = await admin
    .from('api_topups')
    .insert({
      workspace_id: workspaceId,
      created_by: null,
      credit_micros: quote.creditMicros,
      bonus_micros: quote.bonusMicros,
      bonus_bps: quote.bonusBps,
      fee_micros: quote.feeMicros,
      charged_micros: quote.chargedMicros,
      currency: 'usd',
      provider: 'stripe',
      status: 'pending',
      source: 'auto',
    })
    .select('id')
    .single();
  if (insertErr || !topupRow) {
    const message = insertErr?.message ?? 'Could not create the auto top-up record.';
    await updateWalletError(workspaceId, message);
    return { ok: false, code: 'topup_record_failed', error: message };
  }
  const topupId = (topupRow as { id: string }).id;

  let pi: Stripe.PaymentIntent;
  try {
    pi = await stripe().paymentIntents.create(
      {
        amount: quote.chargedCents,
        currency: 'usd',
        customer: saved.customerId,
        payment_method: saved.paymentMethodId,
        off_session: true,
        confirm: true,
        description: 'Sosial PAYG automatic top-up',
        metadata: {
          kind: 'api_topup_auto',
          workspace_id: workspaceId,
          topup_id: topupId,
        },
      },
      { idempotencyKey: `api-payg-auto-topup:${topupId}` },
    );
  } catch (e) {
    const raw = e instanceof Error ? e.message : 'Automatic top-up payment failed.';
    const message = raw.slice(0, 300);
    await admin
      .from('api_topups')
      .update({ status: 'failed' })
      .eq('id', topupId)
      .eq('status', 'pending');
    await updateWalletError(workspaceId, message);
    return { ok: false, code: 'charge_failed', topupId, error: message };
  }

  if (pi.status !== 'succeeded') {
    const message = 'Automatic top-up needs card authentication. Top up manually or use another card.';
    await admin
      .from('api_topups')
      .update({ status: 'failed' })
      .eq('id', topupId)
      .eq('status', 'pending');
    await updateWalletError(workspaceId, message);
    return { ok: false, code: 'authentication_required', topupId, error: message };
  }

  const { error: creditErr } = await admin.rpc('api_wallet_topup', {
    p_topup_id: topupId,
    p_stripe_session: null,
    p_payment_intent: pi.id,
  });
  if (creditErr) {
    const message = `Auto top-up charged but could not credit the wallet: ${creditErr.message}`;
    await updateWalletError(workspaceId, message);
    return { ok: false, code: 'credit_failed', topupId, error: message };
  }
  await admin
    .from('api_wallets')
    .update({ auto_topup_payment_method_id: saved.paymentMethodId, auto_topup_last_error: null })
    .eq('workspace_id', workspaceId);
  return { ok: true, topupId, amountMicros };
}

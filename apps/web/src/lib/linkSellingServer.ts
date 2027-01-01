import 'server-only';
import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getEntitlement } from '@/lib/billing/entitlement';
import { stripe, stripeConfigured } from '@/lib/billing/stripe';
import type { LinkBlock } from '@/lib/linkPage';
import { canSell, cleanSell, SHIP_COUNTRIES, sellFee, type SellerStatus } from '@/lib/linkSelling';

/**
 * Selling on link pages, server side (p200; rules in lib/linkSelling).
 *
 * Sellers connect a Stripe account of their own: Stripe hosts the sign-up,
 * charges them its fees, and carries refunds, disputes and fraud losses with
 * them. Each sale is a Checkout on that account (a direct charge) with
 * Sosial's fee as an application fee. Prices come from the page's published
 * release, never from the request.
 */

export interface SellerRow {
  workspace_id: string;
  stripe_account_id: string;
  country: string;
  charges_enabled: boolean;
  payouts_enabled: boolean;
  details_submitted: boolean;
}

const SELLER_COLS = 'workspace_id,stripe_account_id,country,charges_enabled,payouts_enabled,details_submitted';

export async function sellerRow(admin: SupabaseClient, workspaceId: string): Promise<SellerRow | null> {
  const { data } = await admin.from('seller_accounts').select(SELLER_COLS).eq('workspace_id', workspaceId).maybeSingle();
  return (data as SellerRow | null) ?? null;
}

export function statusOf(row: SellerRow | null): SellerStatus {
  if (!row) return { connected: false, ready: false };
  return { connected: true, ready: row.charges_enabled, country: row.country, submitted: row.details_submitted };
}

/** Create the workspace's Stripe account (once), in the seller's country. */
export async function ensureAccount(admin: SupabaseClient, workspaceId: string, country: string, email: string | null): Promise<SellerRow> {
  const existing = await sellerRow(admin, workspaceId);
  if (existing) return existing;
  const account = await stripe().accounts.create({
    country,
    email: email ?? undefined,
    // Like a Standard account: the seller has Stripe's full dashboard and pays
    // Stripe's fees; Stripe, not Sosial, carries negative balances.
    controller: {
      stripe_dashboard: { type: 'full' },
      fees: { payer: 'account' },
      losses: { payments: 'stripe' },
      requirement_collection: 'stripe',
    },
    metadata: { workspace_id: workspaceId, source: 'sosial_link_page' },
  });
  const row: SellerRow = {
    workspace_id: workspaceId,
    stripe_account_id: account.id,
    country,
    charges_enabled: !!account.charges_enabled,
    payouts_enabled: !!account.payouts_enabled,
    details_submitted: !!account.details_submitted,
  };
  const { error } = await admin.from('seller_accounts').insert(row);
  if (error) throw new Error(error.message);
  return row;
}

/** Stripe's hosted sign-up for the account (a fresh link each time; they expire). */
export async function onboardingLink(accountId: string, origin: string): Promise<string> {
  const link = await stripe().accountLinks.create({
    account: accountId,
    type: 'account_onboarding',
    refresh_url: `${origin}/api/sell/connect?again=1`,
    return_url: `${origin}/api/sell/return`,
  });
  return link.url;
}

/** Copy Stripe's flags onto our row (account.updated, and on return from sign-up). */
export async function syncAccount(admin: SupabaseClient, account: Stripe.Account): Promise<void> {
  await admin
    .from('seller_accounts')
    .update({
      charges_enabled: !!account.charges_enabled,
      payouts_enabled: !!account.payouts_enabled,
      details_submitted: !!account.details_submitted,
      default_currency: account.default_currency ?? null,
    })
    .eq('stripe_account_id', account.id);
}

/**
 * A Checkout for one product on a published page, or why not. The product,
 * its price and the seller come from the server; the fee from the seller's
 * plan at the moment of the sale.
 */
export async function checkoutFor(
  admin: SupabaseClient,
  page: { id: string; workspace_id: string; handle: string },
  block: LinkBlock,
  origin: string,
): Promise<{ url: string } | { error: string }> {
  if (!stripeConfigured()) return { error: 'unavailable' };
  const sell = block.kind === 'product' ? cleanSell(block.data?.sell) : undefined;
  if (!sell) return { error: 'not_for_sale' };
  const [seller, ent] = await Promise.all([sellerRow(admin, page.workspace_id), getEntitlement(page.workspace_id).catch(() => null)]);
  if (!seller?.charges_enabled) return { error: 'seller_not_ready' };
  if (!ent || !canSell(ent.plan)) return { error: 'seller_not_ready' };

  const pageUrl = `${origin}/@${page.handle}`;
  const meta = { kind: 'link_order', page_id: page.id, block_id: block.id, workspace_id: page.workspace_id, title: block.title.slice(0, 120) };
  const session = await stripe().checkout.sessions.create(
    {
      mode: 'payment',
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: sell.currency,
            unit_amount: sell.amount,
            product_data: {
              name: block.title.slice(0, 120) || 'Product',
              ...(block.subtitle ? { description: block.subtitle.slice(0, 300) } : {}),
            },
          },
        },
      ],
      payment_intent_data: { application_fee_amount: sellFee(ent.plan, sell.amount), metadata: meta },
      metadata: meta,
      ...(sell.ship ? { shipping_address_collection: { allowed_countries: [...SHIP_COUNTRIES] as Stripe.Checkout.SessionCreateParams.ShippingAddressCollection.AllowedCountry[] } } : {}),
      success_url: `${pageUrl}?order={CHECKOUT_SESSION_ID}`,
      cancel_url: pageUrl,
    },
    { stripeAccount: seller.stripe_account_id },
  );
  return session.url ? { url: session.url } : { error: 'unavailable' };
}

/** Record a paid Checkout as an order (the webhook; safe to run twice). */
export async function recordOrder(admin: SupabaseClient, accountId: string, s: Stripe.Checkout.Session): Promise<void> {
  if (s.metadata?.kind !== 'link_order' || s.payment_status !== 'paid') return;
  const workspaceId = s.metadata.workspace_id;
  const seller = workspaceId ? await sellerRow(admin, workspaceId) : null;
  // Only the workspace's own account can record its orders.
  if (!seller || seller.stripe_account_id !== accountId) return;
  const shipping = s.collected_information?.shipping_details ?? null;
  const pi = typeof s.payment_intent === 'string' ? s.payment_intent : s.payment_intent?.id ?? null;
  let fee = 0;
  if (pi) {
    const intent = await stripe().paymentIntents.retrieve(pi, {}, { stripeAccount: accountId }).catch(() => null);
    fee = intent?.application_fee_amount ?? 0;
  }
  await admin.from('link_orders').upsert(
    {
      workspace_id: workspaceId,
      page_id: s.metadata.page_id || null,
      block_id: s.metadata.block_id || null,
      stripe_account_id: accountId,
      checkout_session_id: s.id,
      payment_intent_id: pi,
      title: (s.metadata.title ?? '').slice(0, 120),
      amount_total: s.amount_total ?? 0,
      currency: (s.currency ?? 'usd').toLowerCase(),
      fee_amount: fee,
      buyer_email: s.customer_details?.email ?? null,
      buyer_name: s.customer_details?.name ?? null,
      shipping: shipping ? { name: shipping.name, address: shipping.address } : null,
      status: 'paid',
    },
    { onConflict: 'checkout_session_id', ignoreDuplicates: true },
  );
}

/** A refund on an order's charge (charge.refunded). */
export async function recordRefund(admin: SupabaseClient, charge: Stripe.Charge): Promise<void> {
  const pi = typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.payment_intent?.id;
  if (!pi) return;
  const status = charge.amount_refunded >= charge.amount ? 'refunded' : 'partially_refunded';
  // The CRM takes what went back off the sale (p380).
  await admin.from('link_orders').update({ status, refunded_amount: charge.amount_refunded }).eq('payment_intent_id', pi);
}

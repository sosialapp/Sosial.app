import 'server-only';
import type Stripe from 'stripe';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { stripe } from '@/lib/billing/stripe';

/**
 * A failed Stripe payment keeps the paid plan for this many days. After that
 * the workspace runs on Free until the invoice is paid. Nothing is deleted.
 */
export const GRACE_DAYS = 3;
const GRACE_SECONDS = GRACE_DAYS * 24 * 60 * 60;

type InvoiceLike = Pick<Stripe.Invoice, 'attempted' | 'created'> & {
  status_transitions?: { finalized_at: number | null } | null;
};

/**
 * When a past-due subscription stops giving the paid plan (ISO).
 *
 * Counted from the OLDEST unpaid invoice, so Stripe's retries and later
 * renewals never restart the clock. Never later than the billing period's end.
 */
export function graceEnd(
  openInvoices: InvoiceLike[],
  period: { currentPeriodStart: string | null; currentPeriodEnd: string | null },
): string | null {
  const failed = openInvoices
    .filter((i) => i.attempted)
    .map((i) => i.status_transitions?.finalized_at ?? i.created);
  const from = failed.length
    ? Math.min(...failed) * 1000
    : period.currentPeriodStart
      ? Date.parse(period.currentPeriodStart)
      : null;
  if (from === null) return period.currentPeriodEnd;
  const end = from + GRACE_SECONDS * 1000;
  const periodEnd = period.currentPeriodEnd ? Date.parse(period.currentPeriodEnd) : Infinity;
  return new Date(Math.min(end, periodEnd)).toISOString();
}

export async function openInvoices(subscriptionId: string): Promise<Stripe.Invoice[]> {
  const { data } = await stripe().invoices.list({ subscription: subscriptionId, status: 'open', limit: 100 });
  return data;
}

/** Stripe's own page for the oldest unpaid invoice, where any card can be used. */
export async function unpaidInvoiceUrl(subscriptionId: string): Promise<string | null> {
  const open = (await openInvoices(subscriptionId)).filter((i) => i.hosted_invoice_url);
  open.sort((a, b) => a.created - b.created);
  return open[0]?.hosted_invoice_url ?? null;
}

/** The subscription an invoice belongs to. Newer Stripe API versions moved it under `parent`. */
export function invoiceSubscriptionId(invoice: Stripe.Invoice): string | null {
  const legacy = (invoice as unknown as { subscription?: string | { id: string } | null }).subscription;
  const sub = legacy ?? invoice.parent?.subscription_details?.subscription ?? null;
  return typeof sub === 'string' ? sub : sub?.id ?? null;
}

export interface FailedPayment {
  plan: string;
  /** the paid plan ends, or ended, at this time */
  endsAt: string | null;
}

/** This workspace's failed Stripe payment, also after its plan dropped to Free. */
export async function failedPayment(workspaceId: string): Promise<FailedPayment | null> {
  const { data } = await supabaseAdmin()
    .from('subscriptions')
    .select('plan, status, current_period_end, billing_provider, stripe_subscription_id')
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (!data || data.status !== 'past_due' || data.billing_provider === 'google_play' || !data.stripe_subscription_id) return null;
  return { plan: data.plan, endsAt: data.current_period_end };
}

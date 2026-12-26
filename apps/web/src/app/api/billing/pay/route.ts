import { NextResponse } from 'next/server';
import { getWorkspaceContext } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { BILLING_FORBIDDEN } from '@/lib/billing/access';
import { callerCanManageBilling } from '@/lib/billing/accessServer';
import { unpaidInvoiceUrl } from '@/lib/billing/pastDue';
import { stripeConfigured } from '@/lib/billing/stripe';

export const runtime = 'nodejs';

/** Where to pay a failed Stripe payment. Only returns the link, never charges. */
export async function POST() {
  const ctx = await getWorkspaceContext();
  if (!ctx) return NextResponse.json({ error: 'Sign in first.' }, { status: 401 });
  if (!(await callerCanManageBilling(ctx))) {
    return NextResponse.json({ error: BILLING_FORBIDDEN }, { status: 403 });
  }
  if (!stripeConfigured()) {
    return NextResponse.json({ error: 'Billing is not configured yet.' }, { status: 503 });
  }
  try {
    const { data: sub } = await supabaseAdmin()
      .from('subscriptions')
      .select('stripe_subscription_id, billing_provider')
      .eq('workspace_id', ctx.workspace.id)
      .maybeSingle();
    const url =
      sub?.stripe_subscription_id && sub.billing_provider !== 'google_play'
        ? await unpaidInvoiceUrl(sub.stripe_subscription_id)
        : null;
    if (!url) return NextResponse.json({ error: 'There is no unpaid invoice.' }, { status: 409 });
    return NextResponse.json({ url });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Stripe request failed.' }, { status: 502 });
  }
}

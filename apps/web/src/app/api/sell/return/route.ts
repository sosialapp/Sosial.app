import { NextResponse } from 'next/server';
import { getWorkspaceContext } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { stripe, stripeConfigured } from '@/lib/billing/stripe';
import { sellerRow, syncAccount } from '@/lib/linkSellingServer';
import { publicOrigin } from '@/lib/site';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/sell/return: where Stripe's sign-up sends the seller back. Reads
 * the account's state now (the webhook may not have arrived), then opens the
 * Shop section, which shows whether payments are on.
 */
export async function GET(req: Request) {
  const back = NextResponse.redirect(`${publicOrigin(req)}/link-page?view=shop`, 303);
  const ctx = await getWorkspaceContext();
  if (!ctx || !stripeConfigured()) return back;
  const admin = supabaseAdmin();
  const row = await sellerRow(admin, ctx.workspace.id);
  if (row) {
    const account = await stripe().accounts.retrieve(row.stripe_account_id).catch(() => null);
    if (account) await syncAccount(admin, account);
  }
  return back;
}

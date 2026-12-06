import { NextResponse } from 'next/server';
import { getWorkspaceContext } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { getEntitlement } from '@/lib/billing/entitlement';
import { stripeConfigured } from '@/lib/billing/stripe';
import { canSell, feeLabel } from '@/lib/linkSelling';
import { sellerRow, statusOf } from '@/lib/linkSellingServer';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/sell/status: the Shop section's "Get paid" card. Whether this
 * workspace takes payments on its link page, Sosial's fee on its plan, and
 * its latest orders.
 */
export async function GET() {
  const ctx = await getWorkspaceContext();
  if (!ctx) return NextResponse.json({ error: 'Sign in first.' }, { status: 401 });
  let admin;
  try {
    admin = supabaseAdmin();
  } catch {
    return NextResponse.json({ error: 'Selling isn’t available right now.' }, { status: 503 });
  }
  const [row, ent, orders] = await Promise.all([
    sellerRow(admin, ctx.workspace.id),
    getEntitlement(ctx.workspace.id).catch(() => null),
    admin
      .from('link_orders')
      .select('id,title,amount_total,currency,fee_amount,buyer_email,buyer_name,shipping,status,created_at')
      .eq('workspace_id', ctx.workspace.id)
      .order('created_at', { ascending: false })
      .limit(25),
  ]);
  const plan = ent?.plan ?? 'free';
  return NextResponse.json({
    configured: stripeConfigured(),
    canSell: canSell(plan),
    fee: feeLabel(plan),
    seller: statusOf(row),
    orders: orders.data ?? [],
  });
}

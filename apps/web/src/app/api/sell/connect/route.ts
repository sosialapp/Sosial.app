import { NextResponse } from 'next/server';
import { getWorkspaceContext } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { BILLING_FORBIDDEN } from '@/lib/billing/access';
import { callerCanManageBilling } from '@/lib/billing/accessServer';
import { getEntitlement } from '@/lib/billing/entitlement';
import { stripeConfigured } from '@/lib/billing/stripe';
import { canSell, isSellerCountry } from '@/lib/linkSelling';
import { ensureAccount, onboardingLink, sellerRow } from '@/lib/linkSellingServer';
import { publicOrigin } from '@/lib/site';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/sell/connect { country }: start (or carry on) the workspace's
 * Stripe sign-up for selling on its link page; answers { url } to send the
 * seller to. The owner, or an admin allowed to manage billing, can connect.
 *
 * GET /api/sell/connect?again=1: Stripe's refresh address (the sign-up link
 * expired or was reused): a fresh link, straight there.
 */
export async function POST(req: Request) {
  // Every failure answers with a reason (the card shows it) and lands in the log.
  try {
    return await connect(req);
  } catch (e) {
    console.error('[sell/connect]', e);
    return NextResponse.json({ error: 'Couldn’t start the Stripe sign-up. Try again in a minute.' }, { status: 500 });
  }
}

async function connect(req: Request) {
  const ctx = await getWorkspaceContext();
  if (!ctx) return NextResponse.json({ error: 'Sign in first.' }, { status: 401 });
  if (!(await callerCanManageBilling(ctx))) return NextResponse.json({ error: BILLING_FORBIDDEN }, { status: 403 });
  if (!stripeConfigured()) return NextResponse.json({ error: 'Payments aren’t set up yet.' }, { status: 503 });
  const ent = await getEntitlement(ctx.workspace.id).catch(() => null);
  if (!ent || !canSell(ent.plan)) return NextResponse.json({ error: 'Selling comes with every paid plan and the free trial.' }, { status: 403 });

  const body = (await req.json().catch(() => ({}))) as { country?: unknown };
  const admin = supabaseAdmin();
  const existing = await sellerRow(admin, ctx.workspace.id);
  const country = typeof body.country === 'string' ? body.country.toUpperCase() : '';
  if (!existing && !isSellerCountry(country)) return NextResponse.json({ error: 'Pick the country your business is in.' }, { status: 400 });
  try {
    const row = existing ?? (await ensureAccount(admin, ctx.workspace.id, country, ctx.user.email ?? null));
    return NextResponse.json({ url: await onboardingLink(row.stripe_account_id, publicOrigin(req)) });
  } catch (e) {
    console.error('[sell/connect] stripe', e);
    const msg = (e instanceof Error && e.message) || 'Stripe request failed.';
    return NextResponse.json({ error: /country/i.test(msg) ? 'Stripe can’t take sellers from that country yet.' : msg }, { status: 502 });
  }
}

export async function GET(req: Request) {
  const origin = publicOrigin(req);
  const back = NextResponse.redirect(`${origin}/link-page?view=shop`, 303);
  const ctx = await getWorkspaceContext();
  if (!ctx || !stripeConfigured()) return back;
  const row = await sellerRow(supabaseAdmin(), ctx.workspace.id);
  if (!row) return back;
  try {
    return NextResponse.redirect(await onboardingLink(row.stripe_account_id, origin), 303);
  } catch {
    return back;
  }
}

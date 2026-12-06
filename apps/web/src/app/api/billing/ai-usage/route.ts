import { NextResponse } from 'next/server';
import { getWorkspaceContext } from '@/lib/supabase/server';
import { getEntitlement } from '@/lib/billing/entitlement';
import { getUsage } from '@/lib/billing/usage';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET → this month's AI credits for the current team, for the meter under the
 * AI Generate boxes. Any member may read it (it is the same number the
 * Billing page shows); nothing here changes anything.
 *
 * { month: "2026-11", used: 12, limit: 1500 | null, remaining: 1488 | null }
 */
export async function GET() {
  const ctx = await getWorkspaceContext();
  if (!ctx) return NextResponse.json({ error: 'Sign in first.' }, { status: 401 });
  const ent = await getEntitlement(ctx.workspace.id);
  const u = await getUsage(ctx.workspace.id, ent.plan);
  return NextResponse.json(
    { month: u.month, used: u.aiCreditsUsed, limit: u.aiCreditsLimit, remaining: u.aiCreditsRemaining },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}

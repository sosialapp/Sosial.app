import { NextResponse } from 'next/server';
import { getFreePlan } from '@/lib/billing/freePlan';
import { trialAvailable } from '@/lib/billing/trial';
import { getWorkspaceContext } from '@/lib/supabase/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET → the Free plan limits on the current team, and whether its owner can still start a trial. */
export async function GET() {
  const ctx = await getWorkspaceContext();
  if (!ctx) return NextResponse.json({ error: 'Sign in first.' }, { status: 401 });
  const status = await getFreePlan(ctx.workspace.id);
  const trial = status.active && ctx.workspace.role === 'owner' ? await trialAvailable(ctx.workspace.id) : false;
  return NextResponse.json({ ...status, trial }, { headers: { 'Cache-Control': 'no-store' } });
}

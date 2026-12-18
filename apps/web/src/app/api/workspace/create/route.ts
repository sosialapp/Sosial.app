import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { getWorkspaceContext, WORKSPACE_COOKIE } from '@/lib/supabase/server';
import { getOwnerLimits } from '@/lib/billing/effective';

/** Create a new team (workspace) owned by the caller, pin the sosial_ws
 *  cookie to it, and let the client refresh into it. The route pre-checks the
 *  effective owner limit (plan plus any Custom limits override) and the DB
 *  trigger enforce_workspace_limit stays the backstop. */

export async function POST(req: Request) {
  const ctx = await getWorkspaceContext();
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const sb = await (await import('@/lib/supabase/server')).createClient();
  let name = 'New team';
  try {
    const body = (await req.json()) as { name?: unknown };
    const trimmed = typeof body.name === 'string' ? body.name.trim() : '';
    if (trimmed) name = trimmed.slice(0, 80);
  } catch {
    /* no body, default name */
  }

  // Effective owner limit: caller's best active plan plus any active Custom
  // limits override. PAYG hidden workspaces do not count as teams.
  const [ownedRes, effective] = await Promise.all([
    sb.from('workspaces').select('id, is_payg').eq('owner_id', ctx.user.id),
    getOwnerLimits(ctx.user.id, 'free'),
  ]);
  const ownedIds = (ownedRes.data ?? [])
    .filter((w) => (w as { is_payg?: boolean }).is_payg !== true)
    .map((w) => w.id);
  const limit = effective.limits.workspaces;
  if (limit !== null && ownedIds.length >= limit) {
    const plan = effective.plan;
    const error = effective.custom
      ? `Your account allows ${limit} workspace${limit === 1 ? '' : 's'}.`
      : plan === 'free' || plan === 'solo'
        ? 'Creating teams needs a Team, Business or Ultimate plan, upgrade in Billing to create your first team.'
        : `Your plan allows ${limit} teams, upgrade to create more.`;
    return NextResponse.json({ error }, { status: 403 });
  }

  const { data: ws, error } = await sb
    .from('workspaces')
    .insert({ name, owner_id: ctx.user.id })
    .select('id, name')
    .single();
  if (error || !ws) {
    const msg = error?.message ?? 'Could not create the team.';
    const limited = msg.startsWith('WORKSPACE_LIMIT');
    return NextResponse.json(
      { error: limited ? msg.replace(/^WORKSPACE_LIMIT:\s*/, '') : msg },
      { status: limited ? 403 : 500 },
    );
  }
  const ins = await sb.from('workspace_members').insert({
    workspace_id: ws.id,
    user_id: ctx.user.id,
    email: ctx.user.email ?? '',
    role: 'owner',
    status: 'active',
    all_channels: true,
  });
  if (ins.error) {
    return NextResponse.json({ error: ins.error.message }, { status: 500 });
  }
  // p109: the new team becomes the account's active one, so the phone lands
  // here too instead of on whatever it was pinned to.
  await sb
    .from('profiles')
    .update({ active_workspace_id: ws.id })
    .eq('id', ctx.user.id);
  (await cookies()).set(WORKSPACE_COOKIE, ws.id, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 24 * 365,
  });
  return NextResponse.json({ id: ws.id, name: ws.name });
}

import { getEntitlement } from '@/lib/billing/entitlement';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { TEAM_HEADER, unauthorized, verifyApiKey } from '@/lib/apiAuth';
import { allowedTeams } from '@/lib/teamAccess';

export const dynamic = 'force-dynamic';

/** Auth probe, Zapier uses this as its "test authentication" call. */
export async function GET(req: Request) {
  const ctx = await verifyApiKey(req);
  if (!ctx) return unauthorized();
  const admin = supabaseAdmin();
  const { data } = await admin
    .from('workspaces')
    .select('id, name')
    .eq('id', ctx.workspaceId)
    .maybeSingle();
  const row = (data ?? { id: ctx.workspaceId, name: null }) as { id: string; name: string | null };
  const ent = await getEntitlement(ctx.workspaceId);
  // Teams this key can reach; send one's id as the X-Sosial-Team header.
  const teams = ctx.createdBy
    ? await allowedTeams(admin, { homeId: ctx.homeWorkspaceId, userId: ctx.createdBy, access: ctx.teamAccess, ids: ctx.teamIds })
    : [{ id: row.id, name: row.name ?? 'Team', role: 'owner', home: true }];
  return Response.json({
    workspace: { id: row.id, name: row.name, plan: ent.plan },
    team_access: ctx.teamAccess,
    team_header: TEAM_HEADER,
    teams: teams.map((t) => ({ id: t.id, name: t.name, role: t.role, home: t.home })),
  });
}

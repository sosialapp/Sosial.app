import { getWorkspaceContext } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { generateApiKey } from '@/lib/apiKeys';
import { getEntitlement } from '@/lib/billing/entitlement';
import { limitsFor, PLANS } from '@/lib/billing/plans';
import { memberTeams, parseTeamAccess } from '@/lib/teamAccess';

export const dynamic = 'force-dynamic';

function forbidden(): Response {
  return Response.json({ error: 'Only workspace owners and admins can manage API keys.' }, { status: 403 });
}

/** List this workspace's keys (hashes never leave the server). */
export async function GET() {
  const ctx = await getWorkspaceContext();
  if (!ctx) return Response.json({ error: 'Sign in first.' }, { status: 401 });
  if (ctx.workspace.role !== 'owner' && ctx.workspace.role !== 'admin') return forbidden();
  const admin = supabaseAdmin();
  const { data, error } = await admin
    .from('workspace_api_keys')
    .select('id, name, key_prefix, created_at, last_used_at, revoked_at, team_access, team_ids')
    .eq('workspace_id', ctx.workspace.id)
    .order('created_at', { ascending: false });
  if (error) return Response.json({ error: 'Could not list keys.' }, { status: 500 });
  // The plan's cap on active keys, so the page can show "2 of 3 active".
  const { plan } = await getEntitlement(ctx.workspace.id);
  // Teams the caller belongs to, for the "which teams can it use" picker.
  const teams = (await memberTeams(admin, ctx.user.id)).map((t) => ({ ...t, current: t.id === ctx.workspace.id }));
  return Response.json({ keys: data ?? [], limit: limitsFor(plan).apiKeys, plan: PLANS[plan].label, teams });
}

/** Mint a key, the plaintext is returned once, right here. */
export async function POST(req: Request) {
  const ctx = await getWorkspaceContext();
  if (!ctx) return Response.json({ error: 'Sign in first.' }, { status: 401 });
  if (ctx.workspace.role !== 'owner' && ctx.workspace.role !== 'admin') return forbidden();
  let name = 'Zapier';
  let scopes: string[] = ['posts:write'];
  let expiresAt: string | null = null;
  let team = parseTeamAccess('own', []);
  try {
    const b = (await req.json()) as { name?: unknown; scopes?: unknown; expires_at?: unknown; team_access?: unknown; team_ids?: unknown };
    team = parseTeamAccess(b.team_access, b.team_ids);
    if (typeof b.name === 'string' && b.name.trim()) name = b.name.trim().slice(0, 60);
    if (Array.isArray(b.scopes)) {
      const allowed = new Set([
        'posts:read', 'posts:write', 'posts:schedule', 'posts:delete',
        'channels:read', 'media:read', 'analytics:read',
        'comments:read', 'comments:write',
        'bank:read', 'bank:write',
      ]);
      const picked = b.scopes.filter((s): s is string => typeof s === 'string' && allowed.has(s));
      if (picked.length > 0) scopes = [...new Set(picked)];
    }
    if (typeof b.expires_at === 'string' && b.expires_at) {
      const t = Date.parse(b.expires_at);
      if (Number.isFinite(t) && t > Date.now()) expiresAt = new Date(t).toISOString();
    }
  } catch {
    /* defaults */
  }
  const admin = supabaseAdmin();
  // Selected teams must be teams the caller is in right now (checked again
  // on every call, so leaving a team later cuts the key off from it).
  if (team.access === 'selected') {
    const mine = new Set((await memberTeams(admin, ctx.user.id)).map((t) => t.id));
    team = { access: 'selected', ids: team.ids.filter((id) => id !== ctx.workspace.id && mine.has(id)) };
    if (!team.ids.length) team = { access: 'own', ids: [] };
  }
  // Active keys are capped by plan (revoked or expired ones don't count), so
  // the generator can't be spammed; revoking one frees a slot.
  const { plan } = await getEntitlement(ctx.workspace.id);
  const cap = limitsFor(plan).apiKeys;
  const { count, error: countErr } = await admin
    .from('workspace_api_keys')
    .select('id', { count: 'exact', head: true })
    .eq('workspace_id', ctx.workspace.id)
    .is('revoked_at', null)
    .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`);
  if (countErr) return Response.json({ error: 'Could not create the key.' }, { status: 500 });
  if ((count ?? 0) >= cap) {
    return Response.json(
      {
        error: `Your ${PLANS[plan].label} plan allows ${cap} active API key${cap === 1 ? '' : 's'}. Revoke one to create another${plan === 'business' || plan === 'ultimate' ? '' : ', or upgrade for more'}.`,
        code: 'key_limit',
      },
      { status: 403 },
    );
  }
  const { key, hash, prefix } = generateApiKey();
  const { data, error } = await admin
    .from('workspace_api_keys')
    .insert({
      workspace_id: ctx.workspace.id,
      name,
      key_hash: hash,
      key_prefix: prefix,
      created_by: ctx.user.id,
      scopes,
      expires_at: expiresAt,
      team_access: team.access,
      team_ids: team.ids,
    })
    .select('id, name, key_prefix, created_at, team_access, team_ids')
    .single();
  if (error || !data) {
    return Response.json({ error: 'Could not create the key.' }, { status: 500 });
  }
  return Response.json({ ...(data as object), key }, { status: 201 });
}

/** Revoke a key, in-flight Zapier calls start failing closed. */
export async function DELETE(req: Request) {
  const ctx = await getWorkspaceContext();
  if (!ctx) return Response.json({ error: 'Sign in first.' }, { status: 401 });
  if (ctx.workspace.role !== 'owner' && ctx.workspace.role !== 'admin') return forbidden();
  let id: unknown;
  try {
    id = ((await req.json()) as { id?: unknown }).id;
  } catch {
    return Response.json({ error: 'Body must be JSON with an `id`.' }, { status: 400 });
  }
  if (typeof id !== 'string' || !id) {
    return Response.json({ error: 'Body must be JSON with an `id`.' }, { status: 400 });
  }
  const admin = supabaseAdmin();
  const { error } = await admin
    .from('workspace_api_keys')
    .update({ revoked_at: new Date().toISOString() })
    .eq('id', id)
    .eq('workspace_id', ctx.workspace.id);
  if (error) return Response.json({ error: 'Could not revoke the key.' }, { status: 500 });
  return Response.json({ revoked: true });
}

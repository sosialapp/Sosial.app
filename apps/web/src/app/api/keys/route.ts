import { getWorkspaceContext } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { generateApiKey } from '@/lib/apiKeys';
import { getEntitlement } from '@/lib/billing/entitlement';
import { getEffectiveLimits } from '@/lib/billing/effective';
import { PLANS } from '@/lib/billing/plans';
import { memberTeams, parseTeamAccess } from '@/lib/teamAccess';
import { parsePostingMode } from '@/lib/postingMode';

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
    .select('id, name, key_prefix, created_at, last_used_at, revoked_at, team_access, team_ids, posting_mode')
    .eq('workspace_id', ctx.workspace.id)
    .order('created_at', { ascending: false });
  if (error) return Response.json({ error: 'Could not list keys.' }, { status: 500 });
  // The plan's cap on active keys, with any Custom limits override applied.
  const { plan } = await getEntitlement(ctx.workspace.id);
  const effective = await getEffectiveLimits(ctx.workspace.id, plan);
  // Teams the caller belongs to, for the "which teams can it use" picker.
  const teams = (await memberTeams(admin, ctx.user.id)).map((t) => ({ ...t, current: t.id === ctx.workspace.id }));
  return Response.json({
    keys: data ?? [],
    limit: effective.limits.apiKeys,
    plan: PLANS[plan].label,
    custom: effective.custom,
    teams,
  });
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
        'messages:read', 'messages:write',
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
  const effective = await getEffectiveLimits(ctx.workspace.id, plan);
  const cap = effective.limits.apiKeys;
  const { count, error: countErr } = await admin
    .from('workspace_api_keys')
    .select('id', { count: 'exact', head: true })
    .eq('workspace_id', ctx.workspace.id)
    .is('revoked_at', null)
    .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`);
  if (countErr) return Response.json({ error: 'Could not create the key.' }, { status: 500 });
  if (cap !== null && (count ?? 0) >= cap) {
    const upgradeHint = effective.custom || plan === 'business' || plan === 'ultimate' ? '' : ', or upgrade for more';
    return Response.json(
      {
        error: `Your account allows ${cap} active API key${cap === 1 ? '' : 's'}. Revoke one to create another${upgradeHint}.`,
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

/** p257: change how much a key / AI connection may do on its own. OAuth keys
 *  rotate on refresh, so the grant behind one keeps the mode too. */
export async function PATCH(req: Request) {
  const ctx = await getWorkspaceContext();
  if (!ctx) return Response.json({ error: 'Sign in first.' }, { status: 401 });
  if (ctx.workspace.role !== 'owner' && ctx.workspace.role !== 'admin') return forbidden();
  let b: { id?: unknown; posting_mode?: unknown };
  try {
    b = (await req.json()) as { id?: unknown; posting_mode?: unknown };
  } catch {
    return Response.json({ error: 'Body must be JSON with an `id` and `posting_mode`.' }, { status: 400 });
  }
  if (typeof b.id !== 'string' || !b.id) return Response.json({ error: 'Missing `id`.' }, { status: 400 });
  const mode = parsePostingMode(b.posting_mode);
  const admin = supabaseAdmin();
  const { data, error } = await admin
    .from('workspace_api_keys')
    .update({ posting_mode: mode })
    .eq('id', b.id)
    .eq('workspace_id', ctx.workspace.id)
    .select('id')
    .maybeSingle();
  if (error) return Response.json({ error: 'Could not update the key.' }, { status: 500 });
  if (!data) return Response.json({ error: 'Key not found.' }, { status: 404 });
  await admin.from('oauth_grants').update({ posting_mode: mode }).eq('key_id', b.id);
  return Response.json({ id: b.id, posting_mode: mode });
}

/**
 * Revoke an active key, or permanently delete a key that is already revoked.
 * In-flight calls on a revoked key fail closed; deleting clears it from the
 * revoked list.
 */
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
  const { data: existing, error: findErr } = await admin
    .from('workspace_api_keys')
    .select('id, revoked_at')
    .eq('id', id)
    .eq('workspace_id', ctx.workspace.id)
    .maybeSingle();
  if (findErr) return Response.json({ error: 'Could not load the key.' }, { status: 500 });
  if (!existing) return Response.json({ error: 'Key not found.' }, { status: 404 });

  if ((existing as { revoked_at?: string | null }).revoked_at) {
    const { error } = await admin
      .from('workspace_api_keys')
      .delete()
      .eq('id', id)
      .eq('workspace_id', ctx.workspace.id)
      .not('revoked_at', 'is', null);
    if (error) return Response.json({ error: 'Could not delete the key.' }, { status: 500 });
    return Response.json({ deleted: true });
  }

  const { error } = await admin
    .from('workspace_api_keys')
    .update({ revoked_at: new Date().toISOString() })
    .eq('id', id)
    .eq('workspace_id', ctx.workspace.id);
  if (error) return Response.json({ error: 'Could not revoke the key.' }, { status: 500 });
  // A revoked OAuth access token must not leave its refresh grant alive.
  await admin.from('oauth_grants').delete().eq('key_id', id);
  return Response.json({ revoked: true });
}

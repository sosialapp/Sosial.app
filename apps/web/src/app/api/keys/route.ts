import { getWorkspaceContext } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { generateApiKey, PAYG_KEY_PREFIX } from '@/lib/apiKeys';
import { getEntitlement } from '@/lib/billing/entitlement';
import { getEffectiveLimits } from '@/lib/billing/effective';
import { PLANS } from '@/lib/billing/plans';
import { memberTeams, parseTeamAccess } from '@/lib/teamAccess';
import { parsePostingMode } from '@/lib/postingMode';
import { ensurePaygAccount, getPaygAccount } from '@/lib/paygAccount';
import { PAYG_ALL_SCOPES, isPaygScope } from '@/lib/apiPaygPermissions';

export const dynamic = 'force-dynamic';

/** Paid API wallet keys are separate from plan keys and capped separately. */
const PAYG_KEY_LIMIT = 10;

function forbidden(): Response {
  return Response.json({ error: 'Only workspace owners and admins can manage API keys.' }, { status: 403 });
}

function parseCapMicros(value: unknown): number | null | 'invalid' {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'number' && typeof value !== 'string') return 'invalid';
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 'invalid';
  const cents = Math.round(n * 100);
  if (Math.abs(n * 100 - cents) > 1e-6) return 'invalid';
  return cents * 10_000;
}

/** List keys for this Sosial workspace or the standalone PAYG developer account. */
export async function GET(req: Request) {
  const ctx = await getWorkspaceContext();
  if (!ctx) return Response.json({ error: 'Sign in first.' }, { status: 401 });
  if (ctx.workspace.role !== 'owner' && ctx.workspace.role !== 'admin') return forbidden();
  const admin = supabaseAdmin();
  const scope = new URL(req.url).searchParams.get('scope');
  if (scope === 'payg') {
    const payg = await ensurePaygAccount(ctx.user.id);
    const { data, error } = await admin
      .from('workspace_api_keys')
      .select('id, name, key_prefix, created_at, last_used_at, revoked_at, team_access, team_ids, posting_mode, billing_mode, scopes, daily_spend_cap_micros, monthly_spend_cap_micros')
      .eq('workspace_id', payg.workspace_id)
      .eq('billing_mode', 'payg')
      .order('created_at', { ascending: false });
    if (error) return Response.json({ error: 'Could not list keys.' }, { status: 500 });
    return Response.json({ keys: data ?? [], limit: PAYG_KEY_LIMIT, plan: 'PAYG', teams: [] });
  }
  const { data, error } = await admin
    .from('workspace_api_keys')
    .select('id, name, key_prefix, created_at, last_used_at, revoked_at, team_access, team_ids, posting_mode, billing_mode')
    .eq('workspace_id', ctx.workspace.id)
    .eq('billing_mode', 'plan')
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
  let scopesProvided = false;
  let expiresAt: string | null = null;
  let team = parseTeamAccess('own', []);
  let billingMode: 'plan' | 'payg' = 'plan';
  let dailySpendCapMicros: number | null = null;
  let monthlySpendCapMicros: number | null = null;
  try {
    const b = (await req.json()) as {
      name?: unknown; scopes?: unknown; expires_at?: unknown; team_access?: unknown; team_ids?: unknown;
      billing_mode?: unknown; daily_spend_cap_usd?: unknown; monthly_spend_cap_usd?: unknown;
      dailySpendCapUsd?: unknown; monthlySpendCapUsd?: unknown;
    };
    const dCap = parseCapMicros(b.daily_spend_cap_usd ?? b.dailySpendCapUsd);
    const mCap = parseCapMicros(b.monthly_spend_cap_usd ?? b.monthlySpendCapUsd);
    if (dCap === 'invalid' || mCap === 'invalid') {
      return Response.json({ error: 'Per-key spend caps must be USD amounts with at most 2 decimals.' }, { status: 400 });
    }
    dailySpendCapMicros = dCap;
    monthlySpendCapMicros = mCap;
    if (b.billing_mode !== undefined && b.billing_mode !== 'plan' && b.billing_mode !== 'payg') {
      return Response.json({ error: 'billing_mode must be "plan" or "payg".' }, { status: 400 });
    }
    billingMode = b.billing_mode === 'payg' ? 'payg' : 'plan';
    team = parseTeamAccess(b.team_access, b.team_ids);
    if (typeof b.name === 'string' && b.name.trim()) name = b.name.trim().slice(0, 60);
    if (Array.isArray(b.scopes)) {
      scopesProvided = true;
      if (billingMode === 'payg') {
        const picked = b.scopes.filter(isPaygScope);
        if (picked.length === 0) {
          return Response.json({ error: 'Pick at least one PAYG key permission.' }, { status: 400 });
        }
        scopes = [...new Set(picked)];
      } else {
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
    }
    if (typeof b.expires_at === 'string' && b.expires_at) {
      const t = Date.parse(b.expires_at);
      if (Number.isFinite(t) && t > Date.now()) expiresAt = new Date(t).toISOString();
    }
  } catch {
    /* defaults */
  }
  const admin = supabaseAdmin();
  let targetWorkspaceId = ctx.workspace.id;
  if (billingMode === 'payg') {
    const payg = await ensurePaygAccount(ctx.user.id);
    targetWorkspaceId = payg.workspace_id;
    if (!scopesProvided) scopes = [...PAYG_ALL_SCOPES];
    team = { access: 'own', ids: [] };
    const { count: paygCount, error: paygCountErr } = await admin
      .from('workspace_api_keys')
      .select('id', { count: 'exact', head: true })
      .eq('workspace_id', targetWorkspaceId)
      .eq('billing_mode', 'payg')
      .is('revoked_at', null)
      .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`);
    if (paygCountErr) return Response.json({ error: 'Could not create the key.' }, { status: 500 });
    if ((paygCount ?? 0) >= PAYG_KEY_LIMIT) {
      return Response.json(
        {
          error: `PAYG API allows ${PAYG_KEY_LIMIT} active wallet keys. Revoke one to create another.`,
          code: 'key_limit',
        },
        { status: 403 },
      );
    }
  }
  // Selected teams must be teams the caller is in right now (checked again
  // on every call, so leaving a team later cuts the key off from it).
  if (team.access === 'selected') {
    const mine = new Set((await memberTeams(admin, ctx.user.id)).map((t) => t.id));
    team = { access: 'selected', ids: team.ids.filter((id) => id !== ctx.workspace.id && mine.has(id)) };
    if (!team.ids.length) team = { access: 'own', ids: [] };
  }
  // Plan keys are capped by the subscription plan (revoked or expired ones
  // don't count). Paid API wallet keys are a separate product and are metered
  // against the wallet instead.
  if (billingMode === 'plan') {
    const { plan } = await getEntitlement(ctx.workspace.id);
    const effective = await getEffectiveLimits(ctx.workspace.id, plan);
    const cap = effective.limits.apiKeys;
    const { count, error: countErr } = await admin
      .from('workspace_api_keys')
      .select('id', { count: 'exact', head: true })
      .eq('workspace_id', ctx.workspace.id)
      .eq('billing_mode', 'plan')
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
  }
  const { key, hash, prefix } = generateApiKey(billingMode === 'payg' ? PAYG_KEY_PREFIX : undefined);
  const { data, error } = await admin
    .from('workspace_api_keys')
    .insert({
      workspace_id: targetWorkspaceId,
      name,
      key_hash: hash,
      key_prefix: prefix,
      created_by: ctx.user.id,
      scopes,
      expires_at: expiresAt,
      team_access: team.access,
      team_ids: team.ids,
      billing_mode: billingMode,
      daily_spend_cap_micros: dailySpendCapMicros,
      monthly_spend_cap_micros: monthlySpendCapMicros,
    })
    .select('id, name, key_prefix, created_at, team_access, team_ids, billing_mode, scopes, daily_spend_cap_micros, monthly_spend_cap_micros')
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
  let b: {
    id?: unknown; posting_mode?: unknown; daily_spend_cap_usd?: unknown; monthly_spend_cap_usd?: unknown;
    dailySpendCapUsd?: unknown; monthlySpendCapUsd?: unknown;
  };
  try {
    b = (await req.json()) as typeof b;
  } catch {
    return Response.json({ error: 'Body must be JSON with an `id`.' }, { status: 400 });
  }
  if (typeof b.id !== 'string' || !b.id) return Response.json({ error: 'Missing `id`.' }, { status: 400 });
  const patch: Record<string, unknown> = {};
  if (b.posting_mode !== undefined) patch.posting_mode = parsePostingMode(b.posting_mode);
  if (b.daily_spend_cap_usd !== undefined || b.dailySpendCapUsd !== undefined) {
    const cap = parseCapMicros(b.daily_spend_cap_usd ?? b.dailySpendCapUsd);
    if (cap === 'invalid') return Response.json({ error: 'Daily spend cap must be a USD amount.' }, { status: 400 });
    patch.daily_spend_cap_micros = cap;
  }
  if (b.monthly_spend_cap_usd !== undefined || b.monthlySpendCapUsd !== undefined) {
    const cap = parseCapMicros(b.monthly_spend_cap_usd ?? b.monthlySpendCapUsd);
    if (cap === 'invalid') return Response.json({ error: 'Monthly spend cap must be a USD amount.' }, { status: 400 });
    patch.monthly_spend_cap_micros = cap;
  }
  if (!Object.keys(patch).length) return Response.json({ error: 'Send posting_mode or a spend cap to update.' }, { status: 400 });
  const admin = supabaseAdmin();
  const payg = await getPaygAccount(ctx.user.id);
  const workspaceIds = [ctx.workspace.id, ...(payg ? [payg.workspace_id] : [])];
  const { data, error } = await admin
    .from('workspace_api_keys')
    .update(patch)
    .eq('id', b.id)
    .in('workspace_id', workspaceIds)
    .select('id, posting_mode, daily_spend_cap_micros, monthly_spend_cap_micros')
    .maybeSingle();
  if (error) return Response.json({ error: 'Could not update the key.' }, { status: 500 });
  if (!data) return Response.json({ error: 'Key not found.' }, { status: 404 });
  if (patch.posting_mode) await admin.from('oauth_grants').update({ posting_mode: patch.posting_mode }).eq('key_id', b.id);
  return Response.json(data as object);
}

/**
 * Revoke an active key, or permanently delete a key that is already revoked.
 * In-flight calls on a revoked key fail closed; deleting clears the revoked
 * list for both Sosial plan keys and PAYG wallet keys.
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
  const payg = await getPaygAccount(ctx.user.id);
  const workspaceIds = [ctx.workspace.id, ...(payg ? [payg.workspace_id] : [])];
  const { data: existing, error: findErr } = await admin
    .from('workspace_api_keys')
    .select('id, revoked_at')
    .eq('id', id)
    .in('workspace_id', workspaceIds)
    .maybeSingle();
  if (findErr) return Response.json({ error: 'Could not load the key.' }, { status: 500 });
  if (!existing) return Response.json({ error: 'Key not found.' }, { status: 404 });

  if ((existing as { revoked_at?: string | null }).revoked_at) {
    const { error } = await admin
      .from('workspace_api_keys')
      .delete()
      .eq('id', id)
      .in('workspace_id', workspaceIds)
      .not('revoked_at', 'is', null);
    if (error) return Response.json({ error: 'Could not delete the key.' }, { status: 500 });
    return Response.json({ deleted: true });
  }

  const { error } = await admin
    .from('workspace_api_keys')
    .update({ revoked_at: new Date().toISOString() })
    .eq('id', id)
    .in('workspace_id', workspaceIds);
  if (error) return Response.json({ error: 'Could not revoke the key.' }, { status: 500 });
  return Response.json({ revoked: true });
}

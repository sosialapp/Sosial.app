import { supabaseAdmin } from '@/lib/supabase/admin';
import { bearerKey, hashApiKey } from '@/lib/apiKeys';
import { allowedTeams, parseTeamAccess, type TeamAccess } from '@/lib/teamAccess';

export interface ApiKeyContext {
  keyId: string;
  workspaceId: string;
  createdBy: string | null;
  /** Scope strings from the key row (Zapier keys default to posts:write). */
  scopes: string[];
  /** ISO expiry or null. */
  expiresAt: string | null;
  /** The team the key was made in (workspaceId may differ, see X-Sosial-Team). */
  homeWorkspaceId: string;
  /** p173: which teams the key may reach. */
  teamAccess: TeamAccess;
  teamIds: string[];
}

/** Header that picks the team for one /api/v1 call (keys with team access). */
export const TEAM_HEADER = 'x-sosial-team';

/**
 * Bearer verification for /api/v1 (server-only: touches the service-role
 * keys table). Returns the workspace context or null. Touches
 * last_used_at on success (fire-and-forget).
 */
export async function verifyApiKey(req: Request): Promise<ApiKeyContext | null> {
  const key = bearerKey(req.headers.get('authorization'));
  if (!key) return null;
  const admin = supabaseAdmin();
  const { data, error } = await admin
    .from('workspace_api_keys')
    .select('id, workspace_id, created_by, scopes, expires_at, team_access, team_ids')
    .eq('key_hash', hashApiKey(key))
    .is('revoked_at', null)
    .maybeSingle();
  if (error || !data) return null;
  const row = data as {
    id: string; workspace_id: string; created_by: string | null;
    scopes?: string[] | null; expires_at?: string | null;
    team_access?: string | null; team_ids?: string[] | null;
  };
  // Expired keys fail closed (null = never expires; Zapier keys are null).
  if (row.expires_at && Date.parse(row.expires_at) < Date.now()) return null;
  // Awaited: serverless runtimes freeze after the response, so fire-and-
  // forget writes get dropped (and an untracked key is undebuggable).
  try {
    await admin
      .from('workspace_api_keys')
      .update({ last_used_at: new Date().toISOString() })
      .eq('id', row.id);
  } catch {
    /* usage tracking must never fail the call */
  }
  const team = parseTeamAccess(row.team_access, row.team_ids ?? []);
  // Optional X-Sosial-Team: run this call in another team the key may reach.
  // A team the key can't reach fails closed (null = 401), never falls back.
  let workspaceId = row.workspace_id;
  const wanted = (req.headers.get(TEAM_HEADER) ?? '').trim();
  if (wanted && wanted !== row.workspace_id) {
    if (!row.created_by || team.access === 'own') return null;
    const teams = await allowedTeams(admin, { homeId: row.workspace_id, userId: row.created_by, access: team.access, ids: team.ids });
    if (!teams.some((t) => t.id === wanted)) return null;
    workspaceId = wanted;
  }
  // No API call counter here: that feeds the hosted service's public stats.
  return {
    keyId: row.id,
    workspaceId,
    createdBy: row.created_by,
    scopes: row.scopes ?? [],
    expiresAt: row.expires_at ?? null,
    homeWorkspaceId: row.workspace_id,
    teamAccess: team.access,
    teamIds: team.ids,
  };
}

export function unauthorized(): Response {
  return Response.json(
    { error: 'Unauthorized, pass a workspace API key as `Authorization: Bearer <key>`.' },
    { status: 401 },
  );
}

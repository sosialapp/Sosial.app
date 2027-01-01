import { supabaseAdmin } from '@/lib/supabase/admin';
import { bearerKey, hashApiKey } from '@/lib/apiKeys';
import { allowedTeams, isActiveWorkspaceUser, parseTeamAccess, type TeamAccess } from '@/lib/teamAccess';
import { parsePostingMode, type PostingMode } from '@/lib/postingMode';
import {
  rateLimitBlockedResponse,
  takeWorkspaceRequestLimit,
  type RateLimitInfo,
} from '@/lib/apiRateLimit';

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
  /** p257: auto, approve (Approvals queue / tap in Sosial) or draft only. */
  postingMode: PostingMode;
  /** p270: plan keys use the subscription plan; payg keys use the API wallet. */
  billingMode: 'plan' | 'payg';
  /** Shared workspace request budget for this call. */
  rateLimit?: RateLimitInfo;
  /** Non-null when this request must stop with 429/503. */
  rateLimited?: Response;
}

/** Header that picks the team for one /api/v1 call (keys with team access). */
export const TEAM_HEADER = 'x-sosial-team';

/**
 * Bearer verification for Sosial API (/api/v1 and MCP). Plan keys only:
 * PAYG keys are rejected here and must use /api/payg/v2 with verifyPaygKey.
 * Returns the workspace context or null. Touches last_used_at on success.
 */
export async function verifyApiKey(req: Request): Promise<ApiKeyContext | null> {
  const key = bearerKey(req.headers.get('authorization'));
  if (!key) return null;
  const admin = supabaseAdmin();
  const { data, error } = await admin
    .from('workspace_api_keys')
    .select('id, workspace_id, created_by, scopes, expires_at, team_access, team_ids, posting_mode, billing_mode')
    .eq('key_hash', hashApiKey(key))
    .is('revoked_at', null)
    .maybeSingle();
  if (error || !data) return null;
  const row = data as {
    id: string; workspace_id: string; created_by: string | null;
    scopes?: string[] | null; expires_at?: string | null;
    team_access?: string | null; team_ids?: string[] | null;
    posting_mode?: string | null; billing_mode?: string | null;
  };
  // Expired keys fail closed (null = never expires; Zapier keys are null).
  if (row.expires_at && Date.parse(row.expires_at) < Date.now()) return null;
  // Sosial API only. PAYG keys are a separate product on /api/payg/v2.
  if (row.billing_mode === 'payg') return null;
  // A key acts as the person who made it. Once that person is no longer an
  // active member of the home workspace (including after removal or leaving),
  // the key fails closed even without an X-Sosial-Team header. Legacy keys
  // with no creator keep their original workspace behaviour.
  if (row.created_by) {
    let active = false;
    try {
      active = await isActiveWorkspaceUser(admin, row.workspace_id, row.created_by);
    } catch {
      return null;
    }
    if (!active) return null;
  }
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
  // Shared workspace request budget: every API key and MCP connection of the
  // same workspace draws from one counter.
  const rateLimit = await takeWorkspaceRequestLimit(admin, workspaceId);
  const rateLimited = rateLimit.allowed ? undefined : rateLimitBlockedResponse(rateLimit);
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
    postingMode: parsePostingMode(row.posting_mode),
    billingMode: row.billing_mode === 'payg' ? 'payg' : 'plan',
    rateLimit,
    ...(rateLimited ? { rateLimited } : {}),
  };
}

/**
 * p257: a key set to Approve first or Drafts only can't do this public action
 * over the REST API (new posts are handled in POST /posts: Approvals queue or
 * draft). Returns the 403 to send, or null when the key may go ahead.
 */
export function postingModeBlock(ctx: ApiKeyContext, action: string): Response | null {
  if (ctx.postingMode === 'auto') return null;
  const error =
    ctx.postingMode === 'draft'
      ? `This API key is set to Drafts only, so it cannot ${action}. Change it in Sosial under Team, API keys.`
      : `This API key is set to Approve first, so it cannot ${action} through the API. Do it in Sosial, or set the key to Auto under Team, API keys.`;
  return Response.json({ error, code: 'posting_mode', posting_mode: ctx.postingMode }, { status: 403 });
}

export function unauthorized(): Response {
  return Response.json(
    { error: 'Unauthorized, pass a workspace API key as `Authorization: Bearer <key>`.' },
    { status: 401 },
  );
}

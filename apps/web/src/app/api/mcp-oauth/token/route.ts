import { supabaseAdmin } from '@/lib/supabase/admin';
import { generateApiKey } from '@/lib/apiKeys';
import { ACCESS_TTL_SEC, pkceMatches, randomToken, sha256Hex } from '@/lib/mcpOauth';
import { isActiveWorkspaceUser, parseTeamAccess } from '@/lib/teamAccess';
import { parsePostingMode } from '@/lib/postingMode';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'cache-control': 'no-store', pragma: 'no-cache' };

const err = (error: string, status = 400, description?: string) =>
  Response.json({ error, ...(description ? { error_description: description } : {}) }, { status, headers: NO_STORE });

/** Mint an expiring workspace API key plus the refresh grant that owns it. */
async function issue(p: { clientId: string; userId: string; workspaceId: string; scopes: string[]; teamAccess?: string | null; teamIds?: string[] | null; postingMode?: string | null }) {
  const postingMode = parsePostingMode(p.postingMode);
  // p173: the teams picked on the consent screen ride along on every key.
  const team = parseTeamAccess(p.teamAccess, p.teamIds ?? []);
  const admin = supabaseAdmin();
  const { key, hash, prefix } = generateApiKey();
  // Named after the AI app, so Team -> API keys shows which one to revoke.
  const { data: cl } = await admin.from('oauth_clients').select('client_name').eq('client_id', p.clientId).maybeSingle();
  const appName = String((cl as { client_name?: string } | null)?.client_name ?? '').trim().slice(0, 60) || 'AI app';
  const { data, error } = await admin
    .from('workspace_api_keys')
    .insert({
      workspace_id: p.workspaceId,
      name: `${appName} (OAuth)`,
      key_hash: hash,
      key_prefix: prefix,
      created_by: p.userId,
      scopes: p.scopes,
      expires_at: new Date(Date.now() + ACCESS_TTL_SEC * 1000).toISOString(),
      team_access: team.access,
      team_ids: team.ids,
      posting_mode: postingMode,
    })
    .select('id')
    .single();
  if (error || !data) return null;
  const keyId = (data as { id: string }).id;
  const refresh = randomToken(32);
  const { error: gErr } = await admin.from('oauth_grants').insert({
    client_id: p.clientId,
    user_id: p.userId,
    workspace_id: p.workspaceId,
    key_id: keyId,
    scopes: p.scopes,
    refresh_hash: sha256Hex(refresh),
    team_access: team.access,
    team_ids: team.ids,
    posting_mode: postingMode,
  });
  if (gErr) {
    await admin.from('workspace_api_keys').delete().eq('id', keyId);
    return null;
  }
  return Response.json(
    { access_token: key, token_type: 'Bearer', expires_in: ACCESS_TTL_SEC, refresh_token: refresh, scope: p.scopes.join(' ') },
    { headers: NO_STORE },
  );
}

export async function POST(req: Request) {
  const f = new URLSearchParams(await req.text());
  const grant = f.get('grant_type');
  const clientId = f.get('client_id') ?? '';
  const admin = supabaseAdmin();

  if (grant === 'authorization_code') {
    const code = f.get('code') ?? '';
    const verifier = f.get('code_verifier') ?? '';
    // Single use: the row is deleted as it is read, so a replay finds nothing.
    const { data } = await admin
      .from('oauth_codes')
      .delete()
      .eq('code_hash', sha256Hex(code))
      .select('client_id, user_id, workspace_id, redirect_uri, code_challenge, scopes, expires_at, team_access, team_ids, posting_mode')
      .maybeSingle();
    const row = data as {
      client_id: string; user_id: string; workspace_id: string; redirect_uri: string;
      code_challenge: string; scopes: string[]; expires_at: string; posting_mode?: string | null;
      team_access: string | null; team_ids: string[] | null;
    } | null;
    if (!row || row.client_id !== clientId || Date.parse(row.expires_at) < Date.now()) {
      return err('invalid_grant', 400, 'Code is invalid or expired.');
    }
    if (f.get('redirect_uri') !== row.redirect_uri) return err('invalid_grant', 400, 'redirect_uri mismatch.');
    if (!pkceMatches(verifier, row.code_challenge)) return err('invalid_grant', 400, 'PKCE verification failed.');
    if (!(await isActiveWorkspaceUser(admin, row.workspace_id, row.user_id).catch(() => false))) {
      return err('invalid_grant', 400, 'This authorization is no longer active.');
    }
    const out = await issue({ clientId, userId: row.user_id, workspaceId: row.workspace_id, scopes: row.scopes, teamAccess: row.team_access, teamIds: row.team_ids, postingMode: row.posting_mode });
    return out ?? err('server_error', 500);
  }

  if (grant === 'refresh_token') {
    const refresh = f.get('refresh_token') ?? '';
    const { data: g } = await admin
      .from('oauth_grants')
      .select('client_id, user_id, workspace_id, key_id, scopes, team_access, team_ids, posting_mode')
      .eq('refresh_hash', sha256Hex(refresh))
      .maybeSingle();
    const row = g as { client_id: string; user_id: string; workspace_id: string; key_id: string; scopes: string[]; team_access: string | null; team_ids: string[] | null; posting_mode?: string | null } | null;
    if (!row || row.client_id !== clientId) return err('invalid_grant', 400, 'Refresh token is invalid.');
    const { data: keyRow, error: keyErr } = await admin
      .from('workspace_api_keys')
      .select('revoked_at')
      .eq('id', row.key_id)
      .maybeSingle();
    if (keyErr) return err('server_error', 500);
    const stillAllowed = !!keyRow
      && !(keyRow as { revoked_at?: string | null }).revoked_at
      && await isActiveWorkspaceUser(admin, row.workspace_id, row.user_id).catch(() => false);
    if (!stillAllowed) {
      await admin.from('workspace_api_keys').delete().eq('id', row.key_id);
      return err('invalid_grant', 400, 'This authorization is no longer active.');
    }
    // Rotation: deleting the old key cascades the old grant, so a refresh
    // token works once; the response carries the new pair.
    const { error: delErr } = await admin.from('workspace_api_keys').delete().eq('id', row.key_id);
    if (delErr) return err('server_error', 500);
    const out = await issue({ clientId, userId: row.user_id, workspaceId: row.workspace_id, scopes: row.scopes, teamAccess: row.team_access, teamIds: row.team_ids, postingMode: row.posting_mode });
    return out ?? err('server_error', 500);
  }

  return err('unsupported_grant_type');
}

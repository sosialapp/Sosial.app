import { getWorkspaceContext } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { CODE_TTL_SEC, OAUTH_SCOPES, randomToken, redirectWith, sha256Hex } from '@/lib/mcpOauth';
import { memberTeams, parseTeamAccess } from '@/lib/teamAccess';
import { parsePostingMode } from '@/lib/postingMode';

export const dynamic = 'force-dynamic';

/** The consent form posts here. Re-validates everything the page showed: the
 *  form fields are untrusted. Allow issues a single-use code; Deny returns
 *  access_denied. Only a registered redirect URI is ever redirected to. */
export async function POST(req: Request) {
  const ctx = await getWorkspaceContext();
  if (!ctx) return Response.json({ error: 'Sign in first.' }, { status: 401 });
  const f = await req.formData();
  const s = (k: string) => String(f.get(k) ?? '');
  const clientId = s('client_id');
  const redirectUri = s('redirect_uri');
  const state = s('state');
  const challenge = s('code_challenge');

  const admin = supabaseAdmin();
  const { data: client } = await admin
    .from('oauth_clients')
    .select('client_id, redirect_uris')
    .eq('client_id', clientId)
    .maybeSingle();
  const uris = (client as { redirect_uris?: string[] } | null)?.redirect_uris ?? [];
  if (!client || !uris.includes(redirectUri)) {
    return Response.json({ error: 'Unknown client or redirect URI.' }, { status: 400 });
  }
  const back = (params: Record<string, string>) =>
    new Response(null, { status: 303, headers: { Location: redirectWith(redirectUri, { ...params, state }) } });

  if (s('decision') !== 'allow') return back({ error: 'access_denied' });
  if (!/^[A-Za-z0-9_-]{43}$/.test(challenge) || s('code_challenge_method') !== 'S256') {
    return back({ error: 'invalid_request', error_description: 'PKCE S256 is required.' });
  }
  // Only owners and admins may hand out workspace access (same rule as API keys).
  if (ctx.workspace.role !== 'owner' && ctx.workspace.role !== 'admin') {
    return back({ error: 'access_denied', error_description: 'Only workspace owners and admins can connect Claude.' });
  }
  // Teams picked on the consent screen; selected ones must be teams this
  // user is in (the form is untrusted).
  let team = parseTeamAccess(s('team_access'), f.getAll('team_ids').map(String));
  if (team.access === 'selected') {
    const mine = new Set((await memberTeams(admin, ctx.user.id)).map((t) => t.id));
    const ids = team.ids.filter((id) => id !== ctx.workspace.id && mine.has(id));
    team = ids.length ? { access: 'selected', ids } : { access: 'own', ids: [] };
  }
  const code = randomToken(32);
  const { error } = await admin.from('oauth_codes').insert({
    code_hash: sha256Hex(code),
    client_id: clientId,
    user_id: ctx.user.id,
    workspace_id: ctx.workspace.id,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    scopes: OAUTH_SCOPES,
    team_access: team.access,
    team_ids: team.ids,
    posting_mode: parsePostingMode(s('posting_mode')),
    expires_at: new Date(Date.now() + CODE_TTL_SEC * 1000).toISOString(),
  });
  if (error) return back({ error: 'server_error' });
  return back({ code });
}

import { NextResponse } from 'next/server';
import { createHash, randomBytes } from 'node:crypto';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { authorizeUrl, isOAuthProvider, type OAuthConfig } from '@/lib/oauth';
import { configForClientId } from '@/lib/apiOAuthApps';
import { isPaygOAuthProvider } from '@/lib/apiOAuthProviders';
import { publicOrigin, siteUrl } from '@/lib/site';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SUPPORTED = new Set(['instagram', 'facebook', 'threads', 'tiktok', 'x', 'youtube', 'linkedin', 'pinterest']);
const VERIFIER_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';

function newVerifier(): string {
  const rand = randomBytes(64);
  let out = '';
  for (const byte of rand) out += VERIFIER_ALPHABET[byte % VERIFIER_ALPHABET.length];
  return out;
}

function back(origin: string, id: string, msg?: string): Response {
  const u = new URL(`/connect/${id}`, origin);
  if (msg) u.searchParams.set('error', msg);
  return NextResponse.redirect(u);
}

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const requestOrigin = publicOrigin(req);
  // OAuth apps (shared and BYO) register the callback on the main site, so
  // start and callback always use the main site even when called from an api. host.
  const origin = requestOrigin.includes('://api.') ? siteUrl() : requestOrigin;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return back(origin, id, 'Connect session not found.');
  const admin = supabaseAdmin();
  const { data } = await admin
    .from('api_connect_sessions')
    .select('id, workspace_id, provider, state, status, expires_at, oauth_app_id')
    .eq('id', id)
    .maybeSingle();
  const s = data as {
    id: string; workspace_id: string; provider: string; state: string;
    status: string; expires_at: string; oauth_app_id: string | null;
  } | null;
  if (!s || !SUPPORTED.has(s.provider) || !isOAuthProvider(s.provider)) return back(origin, id, 'Connect session not found.');
  if (s.status !== 'pending') return back(origin, id, 'This connect session is already complete.');
  if (Date.parse(s.expires_at) < Date.now()) {
    await admin.from('api_connect_sessions').update({ status: 'expired' }).eq('id', s.id);
    return back(origin, id, 'This connect link expired. Create a new one.');
  }

  let challenge: string | undefined;
  let verifier: string | null = null;
  if (s.provider === 'x') {
    verifier = newVerifier();
    challenge = createHash('sha256').update(verifier).digest('base64url');
    await admin.from('api_connect_sessions').update({ code_verifier: verifier }).eq('id', s.id);
  }

  let config: OAuthConfig;
  if (s.oauth_app_id) {
    if (!isPaygOAuthProvider(s.provider)) return back(origin, id, 'Unsupported provider.');
    const { data: appData, error: appErr } = await admin
      .from('api_oauth_apps')
      .select('id, client_id')
      .eq('id', s.oauth_app_id)
      .eq('workspace_id', s.workspace_id)
      .maybeSingle();
    const app = appData as { id: string; client_id: string } | null;
    if (appErr) return back(origin, id, 'Could not load your OAuth app configuration.');
    if (!app) return back(origin, id, 'You removed this OAuth app. Add it again and create a new connect session.');
    config = configForClientId(s.provider, app.client_id);
  } else {
    const { data: globalConfig, error } = await admin.functions.invoke('oauth-config', { method: 'GET' });
    if (error) return back(origin, id, 'Could not load provider configuration.');
    config = (globalConfig ?? {}) as OAuthConfig;
  }
  const { data: workspace } = await admin
    .from('workspaces')
    .select('is_payg')
    .eq('id', s.workspace_id)
    .maybeSingle();
  const isPayg = (workspace as { is_payg?: boolean } | null)?.is_payg === true;
  let dest: string;
  try {
    dest = authorizeUrl({
      provider: s.provider as Parameters<typeof authorizeUrl>[0]['provider'],
      config,
      redirectUri: `${origin}/api/connect/callback`,
      state: s.state,
      challenge,
      xInbox: isPayg,
    });
  } catch (e) {
    return back(origin, id, e instanceof Error ? e.message : 'Provider is not configured.');
  }
  return NextResponse.redirect(dest);
}

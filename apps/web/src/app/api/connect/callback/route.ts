import { NextResponse } from 'next/server';
import { randomBytes } from 'node:crypto';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { publicOrigin } from '@/lib/site';
import { edgeErrorBody } from '@/lib/functions';
import { readOAuthAppSecret } from '@/lib/apiOAuthApps';
import { importHostedConnectAccount } from '@/lib/apiConnectFinish';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface SessionRow {
  id: string;
  workspace_id: string;
  profile_id: string;
  api_key_id: string | null;
  provider: string;
  state: string;
  code_verifier: string | null;
  redirect_url: string | null;
  status: string;
  oauth_app_id: string | null;
}

interface ExchangePayload {
  error?: string;
  access_token?: string;
  refresh_token?: string;
  expires_at?: string;
  refresh_expires_at?: string;
  external_id?: string;
  display_name?: string;
  handle?: string;
  instance_url?: string;
  metadata?: Record<string, unknown>;
  pages?: {
    id?: string;
    name?: string;
    access_token?: string;
    picture?: string;
    missing?: boolean;
    viaBusiness?: boolean;
  }[];
  meta_user_id?: string;
  user_token?: string;
}

function finish(origin: string, s: SessionRow, ok: boolean, extra: Record<string, string>, error?: string): Response {
  const base = s.redirect_url || `${origin}/connect/${s.id}`;
  let u: URL;
  try {
    u = new URL(base, origin);
  } catch {
    u = new URL(`${origin}/connect/${s.id}`);
  }
  if (ok) {
    u.searchParams.set('connected', s.provider);
    for (const [k, v] of Object.entries(extra)) u.searchParams.set(k, v);
  } else {
    u.searchParams.set('error', error || 'Connect failed.');
    u.searchParams.set('session_id', s.id);
  }
  return NextResponse.redirect(u);
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const origin = publicOrigin(req);
  const state = url.searchParams.get('state') ?? '';
  const code = url.searchParams.get('code');
  const providerErr = url.searchParams.get('error');
  const admin = supabaseAdmin();
  const { data } = await admin.from('api_connect_sessions').select('*').eq('state', state).maybeSingle();
  const s = data as SessionRow | null;
  if (!s) {
    const u = new URL('/connect', origin);
    u.searchParams.set('error', 'Connect session not found or expired.');
    return NextResponse.redirect(u);
  }
  const markError = async (msg: string): Promise<Response> => {
    await admin
      .from('api_connect_sessions')
      .update({ status: 'error', error: msg.slice(0, 300), consumed_at: new Date().toISOString() })
      .eq('id', s.id);
    return finish(origin, s, false, {}, msg);
  };
  if (s.status !== 'pending') return finish(origin, s, false, {}, 'This connect session is already complete.');
  if (providerErr || !code) {
    const desc = url.searchParams.get('error_description') || providerErr || 'The provider refused the login.';
    return markError(desc);
  }

  let customClientId: string | undefined;
  let customClientSecret: string | undefined;
  if (s.oauth_app_id) {
    const { data: appData, error: appErr } = await admin
      .from('api_oauth_apps')
      .select('id, client_id, client_secret_secret_id')
      .eq('id', s.oauth_app_id)
      .eq('workspace_id', s.workspace_id)
      .maybeSingle();
    const app = appData as { id: string; client_id: string; client_secret_secret_id: string | null } | null;
    if (appErr) return markError('Could not load your OAuth app configuration.');
    if (!app) return markError('The OAuth app for this connect session was removed. Add it again and create a new session.');
    const secret = await readOAuthAppSecret(admin, app.client_secret_secret_id);
    if (!secret) return markError('The OAuth app secret is missing. Save the app credentials again and retry.');
    customClientId = app.client_id;
    customClientSecret = secret;
  }

  const { data: exchanged, error: exErr } = await admin.functions.invoke('oauth-exchange', {
    body: {
      provider: s.provider,
      code,
      verifier: s.code_verifier ?? undefined,
      redirect_uri: `${origin}/api/connect/callback`,
      ...(customClientId && customClientSecret
        ? { client_id: customClientId, client_secret: customClientSecret, workspace_id: s.workspace_id }
        : {}),
    },
  });
  const payload = (exchanged ?? {}) as ExchangePayload;
  const exchangeFail = payload.error || (exErr ? (await edgeErrorBody(exErr)) || exErr.message : null);
  if (exchangeFail) return markError(exchangeFail);

  // Facebook tokens are per-Page. Park the Page list in Vault, render the
  // hosted Page picker, and charge/import only after the customer chooses.
  if (s.provider === 'facebook') {
    const pages = (Array.isArray(payload.pages) ? payload.pages : [])
      .filter((p) => typeof p?.id === 'string' && p.id)
      .map((p) => ({
        id: String(p.id),
        name: typeof p.name === 'string' && p.name ? p.name : 'Page',
        access_token: typeof p.access_token === 'string' ? p.access_token : '',
        ...(typeof p.picture === 'string' && p.picture ? { picture: p.picture } : {}),
        ...(p.missing || !p.access_token ? { missing: true } : {}),
        ...(p.viaBusiness ? { viaBusiness: true } : {}),
      }));
    if (!pages.length && !payload.user_token) {
      return markError('No Facebook Pages were found for that login. Ask a Page admin to add you, then connect again.');
    }
    if (pages.length && !pages.some((p) => p.access_token) && !payload.user_token) {
      return markError('No Facebook Page with a content role was found. Ask a Page admin for a Create content role, then connect again.');
    }
    const secretPayload = JSON.stringify({
      pages,
      ...(payload.meta_user_id ? { meta_user_id: payload.meta_user_id } : {}),
      ...(payload.user_token ? { user_token: payload.user_token } : {}),
    });
    const secretName = `api_connect/${s.id}/${randomBytes(8).toString('hex')}`;
    const { data: created, error: vaultErr } = await admin.rpc('vault_create_secret', {
      secret: secretPayload,
      secret_name: secretName,
      secret_description: 'PAYG Facebook Page picker',
    });
    if (vaultErr || !created) return markError('Could not prepare the Facebook Page picker. Try again.');
    const secretId = String(created);
    const { error: updErr } = await admin
      .from('api_connect_sessions')
      .update({ pending_pages_secret_id: secretId, code_verifier: null })
      .eq('id', s.id);
    if (updErr) {
      try {
        await admin.rpc('vault_delete_secret', { secret_id: secretId });
      } catch { /* best effort */ }
      return markError('Could not prepare the Facebook Page picker. Try again.');
    }
    return NextResponse.redirect(`${origin}/connect/${s.id}`);
  }

  if (!payload.access_token || !payload.external_id) return markError('The provider hid the account, try again.');

  const result = await importHostedConnectAccount(admin, s, {
    provider: s.provider,
    external_id: payload.external_id,
    display_name: payload.display_name,
    handle: payload.handle,
    instance_url: payload.instance_url,
    metadata: payload.metadata ?? {},
    access_token: payload.access_token,
    refresh_token: payload.refresh_token,
    expires_at: payload.expires_at,
    refresh_expires_at: payload.refresh_expires_at,
  });
  if (!result.ok) return markError(result.error);

  await admin
    .from('api_connect_sessions')
    .update({ status: 'connected', channel_id: result.channelId, error: null, consumed_at: new Date().toISOString(), code_verifier: null })
    .eq('id', s.id);

  return finish(origin, s, true, {
    profile_id: s.profile_id,
    ...(result.channelId ? { channel_id: result.channelId } : {}),
    session_id: s.id,
  });
}

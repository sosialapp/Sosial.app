import { supabaseAdmin } from '@/lib/supabase/admin';
import { randomToken, validRedirectUris } from '@/lib/mcpOauth';

export const dynamic = 'force-dynamic';

/** RFC 7591 dynamic client registration. Public clients only (PKCE, no secret). */
export async function POST(req: Request) {
  const b = (await req.json().catch(() => null)) as { client_name?: unknown; redirect_uris?: unknown } | null;
  const redirectUris = validRedirectUris(b?.redirect_uris);
  if (!redirectUris) {
    return Response.json(
      { error: 'invalid_redirect_uri', error_description: 'redirect_uris must be 1-5 https (or loopback http) URLs.' },
      { status: 400 },
    );
  }
  const name = (typeof b?.client_name === 'string' && b.client_name.trim() ? b.client_name.trim() : 'MCP client').slice(0, 100);
  const clientId = `mcp_${randomToken(18)}`;
  const { error } = await supabaseAdmin()
    .from('oauth_clients')
    .insert({ client_id: clientId, client_name: name, redirect_uris: redirectUris });
  if (error) return Response.json({ error: 'server_error' }, { status: 500 });
  return Response.json(
    {
      client_id: clientId,
      client_name: name,
      redirect_uris: redirectUris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
    { status: 201 },
  );
}

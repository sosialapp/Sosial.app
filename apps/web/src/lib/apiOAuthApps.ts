import type { OAuthConfig, OAuthProvider } from './oauth';
import type { PaygOAuthProvider } from './apiOAuthProviders';

export interface ApiOAuthAppRow {
  id: string;
  workspace_id: string;
  provider: string;
  client_id: string;
  client_secret_secret_id: string | null;
  created_at: string;
  updated_at: string;
}

/** Build the public OAuthConfig shape used by authorizeUrl for a custom app. */
export function configForClientId(provider: PaygOAuthProvider, clientId: string): OAuthConfig {
  switch (provider) {
    case 'tiktok':
      return { tiktok: { client_key: clientId } };
    case 'instagram':
      return { instagram: { app_id: clientId } };
    case 'facebook':
      return { facebook: { app_id: clientId } };
    case 'threads':
      return { threads: { app_id: clientId } };
    case 'x':
      return { x: { client_id: clientId } };
    case 'youtube':
      return { youtube: { client_id: clientId } };
    case 'linkedin':
      return { linkedin: { client_id: clientId } };
    case 'pinterest':
      return { pinterest: { client_id: clientId } };
  }
}

export function oauthProviderFor(provider: PaygOAuthProvider): OAuthProvider {
  return provider;
}

/** Read the plaintext client secret from Vault. Server-only. */
export async function readOAuthAppSecret(
  admin: { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }> },
  secretId: string | null | undefined,
): Promise<string | null> {
  if (!secretId) return null;
  const { data, error } = await admin.rpc('vault_read_secret', { secret_id: secretId });
  if (error || typeof data !== 'string' || !data) return null;
  return data;
}

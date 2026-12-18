import { createHash, randomBytes } from 'node:crypto';

/**
 * OAuth 2.1 primitives for the MCP connector (pure: no server imports, so
 * vitest covers them). Access tokens are workspace API keys (lib/apiKeys), so
 * /api/mcp needs no new verification path.
 */

/** What a connected client may do: everything an agent needs to manage the
 *  workspace. The user approves once, on the consent screen, and picks the
 *  posting mode there (lib/postingMode: auto, approve first, drafts only). */
export const OAUTH_SCOPES = [
  'posts:read', 'posts:write', 'posts:schedule', 'posts:delete',
  'channels:read', 'media:read', 'analytics:read',
  'comments:read', 'comments:write',
  'messages:read', 'messages:write',
  'bank:read', 'bank:write',
];

export const ACCESS_TTL_SEC = 24 * 60 * 60;
export const CODE_TTL_SEC = 10 * 60;

export const MCP_RESOURCE_PATH = '/api/mcp';

export function sha256Hex(s: string): string {
  return createHash('sha256').update(s, 'utf8').digest('hex');
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** PKCE S256: base64url(sha256(verifier)) must equal the stored challenge. */
export function pkceMatches(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  const computed = createHash('sha256').update(verifier, 'utf8').digest('base64url');
  return computed === challenge;
}

/** https anywhere, or http on a loopback host (native / desktop clients). */
export function isAllowedRedirectUri(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw.length > 500) return false;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.hash) return false;
  if (u.protocol === 'https:') return true;
  return u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]');
}

export function validRedirectUris(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > 5) return null;
  return v.every(isAllowedRedirectUri) ? (v as string[]) : null;
}

/** The redirect with code + state appended (or error, when code is null). */
export function redirectWith(base: string, params: Record<string, string | null | undefined>): string {
  const u = new URL(base);
  for (const [k, v] of Object.entries(params)) if (v) u.searchParams.set(k, v);
  return u.toString();
}

/** RFC 8414 / 9728 documents, built from the public origin. */
export function authorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/api/mcp-oauth/token`,
    registration_endpoint: `${origin}/api/mcp-oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: OAUTH_SCOPES,
  };
}

export function protectedResourceMetadata(origin: string) {
  return {
    resource: `${origin}${MCP_RESOURCE_PATH}`,
    authorization_servers: [origin],
    scopes_supported: OAUTH_SCOPES,
    bearer_methods_supported: ['header'],
  };
}

/** The 401 challenge that points a client at the metadata above. */
export function wwwAuthenticate(origin: string): string {
  return `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource${MCP_RESOURCE_PATH}"`;
}

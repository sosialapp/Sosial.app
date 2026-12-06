import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  authorizationServerMetadata,
  isAllowedRedirectUri,
  pkceMatches,
  validRedirectUris,
  wwwAuthenticate,
} from './mcpOauth';

describe('pkceMatches', () => {
  const verifier = 'a'.repeat(43);
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  it('accepts the matching verifier', () => expect(pkceMatches(verifier, challenge)).toBe(true));
  it('rejects a different verifier or a too-short one', () => {
    expect(pkceMatches('b'.repeat(43), challenge)).toBe(false);
    expect(pkceMatches('short', 'short')).toBe(false);
  });
});

describe('redirect URIs', () => {
  it('allows https and loopback http only', () => {
    expect(isAllowedRedirectUri('https://claude.ai/api/mcp/auth_callback')).toBe(true);
    expect(isAllowedRedirectUri('http://localhost:6274/cb')).toBe(true);
    expect(isAllowedRedirectUri('http://evil.com/cb')).toBe(false);
    expect(isAllowedRedirectUri('javascript:alert(1)')).toBe(false);
    expect(isAllowedRedirectUri('https://a.com/cb#frag')).toBe(false);
  });
  it('needs 1-5 valid entries', () => {
    expect(validRedirectUris([])).toBeNull();
    expect(validRedirectUris(['https://a.com/x', 'ftp://b'])).toBeNull();
    expect(validRedirectUris(['https://a.com/x'])).toEqual(['https://a.com/x']);
  });
});

describe('metadata', () => {
  it('advertises PKCE S256 and public clients', () => {
    const m = authorizationServerMetadata('https://example.com');
    expect(m.code_challenge_methods_supported).toEqual(['S256']);
    expect(m.token_endpoint_auth_methods_supported).toEqual(['none']);
    expect(m.registration_endpoint).toBe('https://example.com/api/mcp-oauth/register');
  });
  it('points the 401 challenge at the path-suffixed resource document', () => {
    expect(wwwAuthenticate('https://example.com')).toBe(
      'Bearer resource_metadata="https://example.com/.well-known/oauth-protected-resource/api/mcp"',
    );
  });
});

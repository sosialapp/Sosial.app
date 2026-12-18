import { describe, expect, it } from 'vitest';
import {
  PAYG_ALL_SCOPES,
  hasPaygPermission,
  isPaygScope,
  parsePaygScopes,
  paygPermissionForRoute,
} from './apiPaygPermissions';

describe('PAYG API key permissions', () => {
  it('treats legacy keys with no payg scope as full access', () => {
    const legacy = parsePaygScopes(['posts:read', 'posts:write', 'channels:read']);
    expect([...legacy].sort()).toEqual(['inbox', 'publish', 'read', 'setup']);
    expect(hasPaygPermission(['posts:write'], 'publish')).toBe(true);
  });

  it('restricts new keys to their selected scopes', () => {
    expect([...parsePaygScopes(['payg:read'])].sort()).toEqual(['read']);
    expect(hasPaygPermission(['payg:read'], 'setup')).toBe(false);
    expect(hasPaygPermission(['payg:publish'], 'publish')).toBe(true);
    expect(hasPaygPermission(['payg:publish'], 'read')).toBe(false);
    expect(PAYG_ALL_SCOPES).toEqual(['payg:read', 'payg:setup', 'payg:publish', 'payg:inbox']);
    expect(isPaygScope('payg:inbox')).toBe(true);
    expect(isPaygScope('posts:write')).toBe(false);
  });

  it('maps routes to permissions before billing', () => {
    expect(paygPermissionForRoute('GET', ['me'])).toBe('read');
    expect(paygPermissionForRoute('GET', ['profiles'])).toBe('read');
    expect(paygPermissionForRoute('POST', ['profiles'])).toBe('setup');
    expect(paygPermissionForRoute('POST', ['connections'])).toBe('setup');
    expect(paygPermissionForRoute('GET', ['accounts'])).toBe('read');
    expect(paygPermissionForRoute('DELETE', ['accounts', 'a', 'posts', 'p'])).toBe('publish');
    expect(paygPermissionForRoute('GET', ['posts'])).toBe('read');
    expect(paygPermissionForRoute('POST', ['posts'])).toBe('publish');
    expect(paygPermissionForRoute('POST', ['posts', 'validate'])).toBe('read');
    expect(paygPermissionForRoute('GET', ['comments'])).toBe('read');
    expect(paygPermissionForRoute('POST', ['comments', 'c', 'reply'])).toBe('inbox');
    expect(paygPermissionForRoute('GET', ['conversations'])).toBe('read');
    expect(paygPermissionForRoute('POST', ['conversations'])).toBe('inbox');
    expect(paygPermissionForRoute('POST', ['webhooks'])).toBe('setup');
    expect(paygPermissionForRoute('GET', ['webhooks'])).toBe('read');
    expect(paygPermissionForRoute('POST', ['media'])).toBe('setup');
    expect(paygPermissionForRoute('GET', ['media', 'm'])).toBe('read');
    expect(paygPermissionForRoute('POST', ['analytics', 'refresh'])).toBe('read');
    expect(paygPermissionForRoute('GET', [])).toBeNull();
    expect(paygPermissionForRoute('GET', ['unknown'])).toBeNull();
  });
});

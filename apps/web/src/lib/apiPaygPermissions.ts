/**
 * PAYG API key permissions. Pure, no server imports, so the console UI and
 * vitest share the same definitions the API route enforces.
 *
 * Existing PAYG keys predate these switches and carry the old plan-scope
 * strings; any key without a `payg:` scope keeps full access so it does not
 * break after deployment.
 */

export type PaygPermissionKey = 'read' | 'setup' | 'publish' | 'inbox';

export interface PaygPermissionDef {
  key: PaygPermissionKey;
  scope: string;
  label: string;
  detail: string;
}

export const PAYG_PERMISSIONS: readonly PaygPermissionDef[] = [
  {
    key: 'read',
    scope: 'payg:read',
    label: 'Read data',
    detail: 'List and get profiles, accounts, posts, analytics, comments, conversations and /me.',
  },
  {
    key: 'setup',
    scope: 'payg:setup',
    label: 'Profiles and setup',
    detail: 'Create or change profiles, connect sessions, webhooks and temporary media uploads.',
  },
  {
    key: 'publish',
    scope: 'payg:publish',
    label: 'Publish and edit posts',
    detail: 'Create, schedule, edit or delete posts and published post targets.',
  },
  {
    key: 'inbox',
    scope: 'payg:inbox',
    label: 'Replies and DMs',
    detail: 'Reply to comments, send DMs, hide comments and start conversations.',
  },
];

export const PAYG_ALL_SCOPES: readonly string[] = PAYG_PERMISSIONS.map((p) => p.scope);

export function isPaygScope(value: unknown): value is string {
  return typeof value === 'string' && PAYG_ALL_SCOPES.includes(value);
}

/**
 * Permissions granted by a key's scopes. Legacy PAYG keys have no `payg:`
 * scopes and keep full access.
 */
export function parsePaygScopes(scopes: string[] | null | undefined): Set<PaygPermissionKey> {
  const list = Array.isArray(scopes) ? scopes : [];
  if (!list.some((s) => typeof s === 'string' && s.startsWith('payg:'))) {
    return new Set(PAYG_PERMISSIONS.map((p) => p.key));
  }
  const out = new Set<PaygPermissionKey>();
  for (const p of PAYG_PERMISSIONS) {
    if (list.includes(p.scope)) out.add(p.key);
  }
  return out;
}

export function hasPaygPermission(
  scopes: string[] | null | undefined,
  permission: PaygPermissionKey,
): boolean {
  return parsePaygScopes(scopes).has(permission);
}

/** Which permission a PAYG v2 route requires. Null means route is unknown/public. */
export function paygPermissionForRoute(method: string, parts: string[]): PaygPermissionKey | null {
  const root = String(parts[0] ?? '');
  const m = String(method || 'GET').toUpperCase();
  if (root === 'me' || root === 'jobs' || root === 'message-requests' || root === 'analytics') {
    return 'read';
  }
  if (root === 'profiles' || root === 'connections') return m === 'GET' ? 'read' : 'setup';
  if (root === 'accounts') return m === 'GET' ? 'read' : 'publish';
  if (root === 'posts') {
    if (parts[1] === 'validate' && m === 'POST') return 'read';
    return m === 'GET' ? 'read' : 'publish';
  }
  if (root === 'comments' || root === 'mentions') return m === 'GET' ? 'read' : 'inbox';
  if (root === 'conversations') return m === 'GET' ? 'read' : 'inbox';
  if (root === 'webhooks' || root === 'media') return m === 'GET' ? 'read' : 'setup';
  return null;
}

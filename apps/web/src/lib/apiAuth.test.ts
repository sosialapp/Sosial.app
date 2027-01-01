import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const state = vi.hoisted(() => ({
  key: null as Record<string, unknown> | null,
  member: null as { role?: string } | null,
  owner: 'owner-1' as string | null,
  updated: 0,
}));

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      if (table === 'workspace_api_keys') {
        return {
          select: () => {
            const q = {
              eq: () => q,
              is: () => q,
              maybeSingle: async () => ({ data: state.key, error: null }),
            };
            return q;
          },
          update: () => ({
            eq: async () => {
              state.updated += 1;
              return { error: null };
            },
          }),
        };
      }
      if (table === 'workspace_members') {
        const q = {
          select: () => q,
          eq: () => q,
          maybeSingle: async () => ({ data: state.member, error: null }),
        };
        return q;
      }
      if (table === 'workspaces') {
        const q = {
          select: () => q,
          eq: () => q,
          maybeSingle: async () => ({ data: { owner_id: state.owner }, error: null }),
        };
        return q;
      }
      throw new Error(`unexpected table ${table}`);
    },
    rpc: async () => ({ data: null, error: null }),
  }),
}));

vi.mock('@/lib/apiRateLimit', () => ({
  takeWorkspaceRequestLimit: async () => ({ allowed: true, limit: 100, remaining: 99, resetAt: Date.now() + 60_000 }),
  rateLimitBlockedResponse: () => null,
}));

import { verifyApiKey } from './apiAuth';

const req = () => new Request('https://example.com/api/v1/me', {
  headers: { authorization: 'Bearer sos_live_test' },
});

const keyRow = (createdBy: string | null) => ({
  id: 'k1',
  workspace_id: 'w1',
  created_by: createdBy,
  scopes: ['posts:read'],
  expires_at: null,
  team_access: 'own',
  team_ids: [],
  posting_mode: 'auto',
  billing_mode: 'plan',
});

beforeEach(() => {
  state.key = keyRow('u1');
  state.member = { role: 'admin' };
  state.owner = 'owner-1';
  state.updated = 0;
});

describe('verifyApiKey membership', () => {
  it('accepts an active member on the home workspace', async () => {
    const ctx = await verifyApiKey(req());
    expect(ctx?.workspaceId).toBe('w1');
  });

  it('rejects a removed member even on the home workspace', async () => {
    state.member = null;
    expect(await verifyApiKey(req())).toBeNull();
    expect(state.updated).toBe(0);
  });

  it('rejects a removed member who does not own the workspace', async () => {
    state.member = null;
    state.owner = 'owner-1';
    expect(await verifyApiKey(req())).toBeNull();
  });

  it('accepts a workspace owner without a member row', async () => {
    state.key = keyRow('owner-1');
    state.member = null;
    state.owner = 'owner-1';
    const ctx = await verifyApiKey(req());
    expect(ctx?.workspaceId).toBe('w1');
  });

  it('keeps legacy keys with no maker working', async () => {
    state.key = keyRow(null);
    state.member = null;
    const ctx = await verifyApiKey(req());
    expect(ctx?.workspaceId).toBe('w1');
  });
});

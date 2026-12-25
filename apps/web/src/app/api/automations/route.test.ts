import { beforeEach, describe, expect, it, vi } from 'vitest';

const saved = vi.hoisted(() => ({ row: null as Record<string, unknown> | null }));

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: () => ({
    from: () => ({
      insert: (row: Record<string, unknown>) => {
        saved.row = row;
        return { select: () => ({ single: async () => ({ data: row, error: null }) }) };
      },
    }),
  }),
}));
vi.mock('@/lib/billing/entitlement', () => ({ getEntitlement: async () => ({ plan: 'solo' }) }));
vi.mock('@/lib/automations', () => {
  const caller = async () => ({ ctx: { workspace: { id: 'ws', role: 'owner' }, user: { id: 'u' } } });
  return { requireAutomationAdmin: caller, requireAutomationMember: caller, isAutomationAdmin: () => true };
});

import { POST } from './route';

const create = (extra: object) =>
  POST(new Request('http://localhost/api/automations', {
    method: 'POST',
    body: JSON.stringify({ name: 'Price', keywords: ['price'], reply_text: 'Hi', ...extra }),
  }));

describe('creating an auto-reply rule', () => {
  beforeEach(() => { saved.row = null; });

  it('goes live when the dry run was switched off', async () => {
    const res = await create({ dry_run: false });
    expect(res.status).toBe(201);
    expect(saved.row?.dry_run).toBe(false);
  });

  it('stays a dry run when asked for, or when nothing was said', async () => {
    await create({ dry_run: true });
    expect(saved.row?.dry_run).toBe(true);
    await create({});
    expect(saved.row?.dry_run).toBe(true);
  });
});

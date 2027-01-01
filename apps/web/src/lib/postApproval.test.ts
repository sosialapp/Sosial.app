import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { needsApproval } from './postApproval';

const admin = (
  row: { role: string } | null,
  error: { message: string } | null = null,
  ownerId = 'u',
) => {
  let table = '';
  const q = {
    select: () => q,
    eq: () => q,
    maybeSingle: async () => (
      table === 'workspaces'
        ? { data: { owner_id: ownerId }, error: null }
        : { data: row, error }
    ),
  };
  return {
    from: (t: string) => {
      table = t;
      return q;
    },
  } as never;
};

describe('needsApproval', () => {
  it('is only for the member role', async () => {
    expect(await needsApproval(admin({ role: 'member' }), 'w', 'u')).toBe(true);
    expect(await needsApproval(admin({ role: 'admin' }), 'w', 'u')).toBe(false);
    expect(await needsApproval(admin({ role: 'owner' }), 'w', 'u')).toBe(false);
  });
  it('leaves workspace owners and keys with no maker alone', async () => {
    expect(await needsApproval(admin(null, null, 'u'), 'w', 'u')).toBe(false);
    expect(await needsApproval(admin({ role: 'member' }), 'w', null)).toBe(false);
  });
  it('fails closed for someone who is no longer on the team', async () => {
    expect(await needsApproval(admin(null, null, 'owner'), 'w', 'removed-admin')).toBe(true);
  });
  it('throws instead of guessing', async () => {
    await expect(needsApproval(admin(null, { message: 'x' }), 'w', 'u')).rejects.toThrow();
  });
});

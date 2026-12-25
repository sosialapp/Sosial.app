import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { needsApproval } from './postApproval';

const admin = (row: { role: string } | null, error: { message: string } | null = null) => {
  const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: row, error }) };
  return { from: () => q } as never;
};

describe('needsApproval', () => {
  it('is only for the member role', async () => {
    expect(await needsApproval(admin({ role: 'member' }), 'w', 'u')).toBe(true);
    expect(await needsApproval(admin({ role: 'admin' }), 'w', 'u')).toBe(false);
    expect(await needsApproval(admin({ role: 'owner' }), 'w', 'u')).toBe(false);
  });
  it('leaves pay-as-you-go owners and keys with no maker alone', async () => {
    expect(await needsApproval(admin(null), 'w', 'u')).toBe(false);
    expect(await needsApproval(admin({ role: 'member' }), 'w', null)).toBe(false);
  });
  it('throws instead of guessing', async () => {
    await expect(needsApproval(admin(null, { message: 'x' }), 'w', 'u')).rejects.toThrow();
  });
});

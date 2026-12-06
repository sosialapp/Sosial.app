import { describe, expect, it } from 'vitest';
import { canManageBilling } from './access';

describe('canManageBilling', () => {
  it('always lets the owner manage billing', () => {
    expect(canManageBilling('owner')).toBe(true);
    expect(canManageBilling('owner', false)).toBe(true);
  });
  it('lets an admin manage billing only when the owner allowed it', () => {
    expect(canManageBilling('admin')).toBe(false);
    expect(canManageBilling('admin', false)).toBe(false);
    expect(canManageBilling('admin', true)).toBe(true);
  });
  it('never lets members or unknown roles manage billing', () => {
    for (const r of ['member', 'viewer', '', null, undefined, 'Owner']) {
      expect(canManageBilling(r), String(r)).toBe(false);
      expect(canManageBilling(r, true), `${String(r)} + flag`).toBe(false);
    }
  });
});

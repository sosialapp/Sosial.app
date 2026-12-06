import { describe, expect, it } from 'vitest';
import {
  BANK_ITEM_LIMITS, BANK_LIMITS, bankRequest, bankWriteError, folderAndBelow, folderPath, parseBankUsed, type BankFolder,
} from './contentBank';
import { PLANS } from './billing/plans';
import { planLimits } from './testSchema';

const f = (id: string, parent_id: string | null, name = id): BankFolder => ({ id, bank_id: 'b', parent_id, name });

describe('content bank', () => {
  it('limits mirror plan_limits (the database enforces them)', () => {
    const banks = planLimits('banks');
    const items = planLimits('bank_items');
    expect(Object.keys(banks).length).toBeGreaterThan(0);
    for (const plan of Object.keys(PLANS) as (keyof typeof PLANS)[]) {
      expect(BANK_LIMITS[plan], `banks ${plan}`).toBe(banks[plan] ?? null);
      expect(BANK_ITEM_LIMITS[plan], `items ${plan}`).toBe(items[plan] ?? null);
    }
  });

  it('turns database errors into readable messages', () => {
    expect(bankWriteError('bank_limit: your plan includes 10 content bank items', 10)).toMatch(/holds 10/);
    expect(bankWriteError('bank_count_limit: your plan includes 1 content banks', null, 1)).toMatch(/1 content bank\./);
    expect(bankWriteError('bank_count_limit: your plan includes 3 content banks', null, 3)).toMatch(/3 content banks/);
    expect(bankWriteError('folder_depth: folders go at most 6 levels deep', null)).toMatch(/6 levels/);
    expect(bankWriteError('folder_loop', null)).toMatch(/inside itself/);
    expect(bankWriteError('violates unique constraint "content_bank_items_one_brand"', 10)).toMatch(/brand profile/);
    expect(bankWriteError('anything else', 10)).toMatch(/Try again/);
  });

  it('walks folders', () => {
    const folders = [f('a', null, 'Products'), f('b', 'a', 'Shirts'), f('c', 'b', 'Batik'), f('d', null, 'FAQ')];
    expect([...folderAndBelow(folders, 'a')].sort()).toEqual(['a', 'b', 'c']);
    expect([...folderAndBelow(folders, 'd')]).toEqual(['d']);
    expect(folderPath(folders, 'c')).toEqual(['Products', 'Shirts', 'Batik']);
    expect(folderPath(folders, null)).toEqual([]);
  });

  it('builds the AI request fields for a bank choice', () => {
    expect(bankRequest({ on: false })).toEqual({ useBank: false });
    expect(bankRequest({ on: true, bankId: null })).toEqual({});
    expect(bankRequest({ on: true, bankId: 'x' })).toEqual({ bank_id: 'x' });
  });

  it('parses the bank field of AI replies defensively', () => {
    expect(parseBankUsed(undefined)).toEqual([]);
    expect(parseBankUsed('nope')).toEqual([]);
    expect(parseBankUsed([{ id: 'a', kind: 'note', title: 'Shipping' }, { kind: 'note' }, null, 3])).toEqual([
      { id: 'a', kind: 'note', title: 'Shipping' },
    ]);
    expect(parseBankUsed([{ id: 'b', kind: 'note', title: 'x'.repeat(200) }])[0].title).toHaveLength(80);
  });
});

import { describe, expect, it } from 'vitest';
import { canSell, cleanSell, feeLabel, formatBytes, formatPrice, fromMinor, publicSell, sellFee, sellProblem, toMinor } from './linkSelling';
import { cleanBlock } from './linkPageClient';
import { cleanBlockData } from './linkBlocks';

describe('selling on link pages', () => {
  it('takes the plan’s share of each sale; every plan can sell', () => {
    expect(sellFee('solo', 10000)).toBe(350);
    expect(sellFee('team', 10000)).toBe(200);
    expect(sellFee('business', 10000)).toBe(100);
    expect(sellFee('solo', 4990)).toBe(175); // 174.65 rounds to 175
    expect(sellFee('free', 10000)).toBe(800);
    expect(canSell('free')).toBe(true);
    expect(feeLabel('free')).toBe('8%');
    expect(canSell('solo')).toBe(true);
    expect(feeLabel('solo')).toBe('3.5%');
    expect(feeLabel('team')).toBe('2%');
  });

  it('reads prices in the currency’s smallest unit', () => {
    expect(toMinor('49.90', 'myr')).toBe(4990);
    expect(toMinor('49.9', 'myr')).toBe(4990);
    expect(toMinor('1,250', 'usd')).toBe(125000);
    expect(toMinor('1500', 'jpy')).toBe(1500);
    expect(toMinor('15.5', 'jpy')).toBeNull();
    expect(toMinor('abc', 'usd')).toBeNull();
    expect(toMinor('1.234', 'usd')).toBeNull();
    expect(fromMinor(4990, 'myr')).toBe('49.90');
    expect(formatPrice(4990, 'myr')).toBe('MYR 49.90');
    expect(formatPrice(1500, 'jpy')).toBe('JPY 1500');
  });

  it('says what’s wrong with a price', () => {
    expect(sellProblem('49.90', 'myr')).toBeNull();
    expect(sellProblem('0.20', 'usd')).toMatch(/lowest price/);
    expect(sellProblem('12.5', 'jpy')).toMatch(/whole number/);
    expect(sellProblem('nine', 'usd')).toMatch(/number/);
  });

  it('keeps only a well-formed sell setting', () => {
    expect(cleanSell({ amount: 4990, currency: 'MYR', ship: true, delivery: ' https://drive.example/x ' })).toEqual({ amount: 4990, currency: 'myr', ship: true, delivery: 'https://drive.example/x' });
    expect(cleanSell({ amount: 4990, currency: 'myr', delivery: 'javascript:alert(1)' })).toEqual({ amount: 4990, currency: 'myr' });
    expect(cleanSell({ amount: 10, currency: 'usd' })).toBeUndefined();
    expect(cleanSell({ amount: 49.5, currency: 'usd' })).toBeUndefined();
    expect(cleanSell({ amount: 4990, currency: 'xyz' })).toBeUndefined();
    expect(cleanSell(null)).toBeUndefined();
  });

  it('never shows visitors the download link or the files', () => {
    expect(publicSell({ amount: 4990, currency: 'myr', delivery: 'https://drive.example/x', files: [{ id: 'a', name: 'x.pdf', size: 1 }] })).toEqual({ amount: 4990, currency: 'myr' });
  });

  it('keeps up to five well-formed files', () => {
    const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    const files = [1, 2, 3, 4, 5, 6].map((n) => ({ id: id(n), name: ` Guide ${n}.pdf `, size: 1000 * n }));
    const out = cleanSell({ amount: 4990, currency: 'myr', files: [...files, { id: id(1), name: 'dupe', size: 1 }, { id: 'nope', name: 'x', size: 1 }] });
    expect(out?.files).toHaveLength(5);
    expect(out?.files?.[0]).toEqual({ id: id(1), name: 'Guide 1.pdf', size: 1000 });
    expect(cleanSell({ amount: 4990, currency: 'myr', files: [] })).toEqual({ amount: 4990, currency: 'myr' });
  });

  it('writes file sizes for people', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(25 * 1024 * 1024)).toBe('25 MB');
    expect(formatBytes(5 * 1024 ** 3)).toBe('5 GB');
  });

  it('a product sold on the page needs no buy link and shows the price it charges', () => {
    const out = cleanBlock({ kind: 'product', title: 'Tote', url: '', price: 'RM49', data: { sell: { amount: 4990, currency: 'myr' } } });
    expect('row' in out && out.row).toMatchObject({ url: null, price: 'MYR 49.90', data: { sell: { amount: 4990, currency: 'myr' } } });
    // A product needs one or the other.
    expect('error' in cleanBlock({ kind: 'product', title: 'Tote', url: '' })).toBe(true);
    // Selling on, but the price didn't pass: a price message, not "add a link".
    const bad = cleanBlock({ kind: 'product', title: 'Tote', url: '', data: { sell: { amount: Number.NaN, currency: 'myr' } } });
    expect('error' in bad && bad.error).toMatch(/price/);
    // A buy-link product is unchanged.
    const link = cleanBlock({ kind: 'product', title: 'Tote', url: 'shop.example/tote', price: 'RM49' });
    expect('row' in link && link.row).toMatchObject({ url: 'https://shop.example/tote', price: 'RM49', data: {} });
    expect(cleanBlockData('product', { sell: { amount: 4990, currency: 'myr' }, junk: 1 })).toEqual({ sell: { amount: 4990, currency: 'myr' } });
  });
});

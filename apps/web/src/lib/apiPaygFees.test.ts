import { describe, expect, it } from 'vitest';
import {
  API_TOPUP_AMOUNTS_USD,
  API_TOPUP_BONUS_TIERS,
  apiTopupBonusBps,
  formatUsdMicros,
  isPresetApiTopupAmount,
  isValidApiTopupAmount,
  parseStripeFeeConfig,
  quoteApiTopup,
} from './apiPaygFees';

describe('API top-up fee gross-up', () => {
  it('grosses up $2 and $5 so the wallet receives the full credit at 2.9% + $0.30', () => {
    const min = quoteApiTopup(2);
    expect(min.creditCents).toBe(200);
    expect(min.feeCents).toBe(37);
    expect(min.chargedCents).toBe(237);
    expect(min.creditMicros).toBe(2_000_000);
    expect(min.feeMicros).toBe(370_000);
    // Stripe fee on $2.37 is 2.9% + $0.30, which comes out below the $0.37 collected.
    expect(237 - (Math.ceil(237 * 0.029) + 30)).toBeGreaterThanOrEqual(200);

    const q = quoteApiTopup(5);
    expect(q.creditCents).toBe(500);
    expect(q.feeCents).toBe(46);
    expect(q.chargedCents).toBe(546);
    expect(q.creditMicros).toBe(5_000_000);
    expect(q.feeMicros).toBe(460_000);
    // Stripe fee on $5.46 is 2.9% + $0.30, which comes out below the $0.46 collected.
    expect(546 - (Math.ceil(546 * 0.029) + 30)).toBeGreaterThanOrEqual(500);
  });

  it('grosses up preset and custom top-ups correctly', () => {
    expect(quoteApiTopup(10).chargedCents).toBe(1061);
    expect(quoteApiTopup(25).chargedCents).toBe(2606);
    expect(quoteApiTopup(50).chargedCents).toBe(5181);
    expect(quoteApiTopup(100).chargedCents).toBe(10330);
    expect(quoteApiTopup(250).chargedCents).toBe(25778);
    // Custom amounts, including cents.
    expect(quoteApiTopup(7.5).chargedCents).toBe(804);
    expect(quoteApiTopup(12.5).chargedCents).toBe(1319);
    expect(quoteApiTopup(12.5).creditMicros).toBe(12_500_000);
  });

  it('accepts custom amounts from $2 up to $10,000 with at most 2 decimals', () => {
    expect(isValidApiTopupAmount(2)).toBe(true);
    expect(isValidApiTopupAmount(5)).toBe(true);
    expect(isValidApiTopupAmount(7.5)).toBe(true);
    expect(isValidApiTopupAmount(12.5)).toBe(true);
    expect(isValidApiTopupAmount(1.99)).toBe(false);
    expect(isValidApiTopupAmount(1)).toBe(false);
    expect(isValidApiTopupAmount(2.005)).toBe(false);
    expect(isValidApiTopupAmount(10_000.01)).toBe(false);
    expect(isValidApiTopupAmount(Number.NaN)).toBe(false);
    expect(isValidApiTopupAmount('10')).toBe(false);
    expect(() => quoteApiTopup(7.5)).not.toThrow();
    expect(() => quoteApiTopup(1.99)).toThrow();
    expect(() => quoteApiTopup(1000)).not.toThrow();
    expect(() => quoteApiTopup(10_000.01)).toThrow();
    expect(API_TOPUP_AMOUNTS_USD).toEqual([10, 25, 50, 100, 250]);
    expect(isPresetApiTopupAmount(10)).toBe(true);
    expect(isPresetApiTopupAmount(5)).toBe(false);
  });

  it('adds tiered bonus credit without changing the charged amount', () => {
    expect(API_TOPUP_BONUS_TIERS.map((t) => [t.creditUsd, t.bonusBps])).toEqual([
      [25, 300],
      [50, 600],
      [100, 1000],
      [250, 1500],
    ]);
    expect(apiTopupBonusBps(10)).toBe(0);
    expect(apiTopupBonusBps(24.99)).toBe(0);
    expect(apiTopupBonusBps(25)).toBe(300);
    expect(apiTopupBonusBps(49.99)).toBe(300);
    expect(apiTopupBonusBps(50)).toBe(600);
    expect(apiTopupBonusBps(99.99)).toBe(600);
    expect(apiTopupBonusBps(100)).toBe(1000);
    expect(apiTopupBonusBps(249.99)).toBe(1000);
    expect(apiTopupBonusBps(250)).toBe(1500);

    const small = quoteApiTopup(10);
    expect(small.bonusCents).toBe(0);
    expect(small.totalCreditCents).toBe(1000);

    const twentyFive = quoteApiTopup(25);
    expect(twentyFive.chargedCents).toBe(2606);
    expect(twentyFive.bonusCents).toBe(75);
    expect(twentyFive.totalCreditCents).toBe(2575);
    expect(twentyFive.totalCreditMicros).toBe(25_750_000);

    const hundred = quoteApiTopup(100);
    expect(hundred.chargedCents).toBe(10330);
    expect(hundred.creditCents).toBe(10000);
    expect(hundred.bonusBps).toBe(1000);
    expect(hundred.bonusCents).toBe(1000);
    expect(hundred.totalCreditCents).toBe(11000);
    expect(hundred.totalCreditMicros).toBe(110_000_000);

    const twoFifty = quoteApiTopup(250);
    expect(twoFifty.bonusCents).toBe(3750);
    expect(twoFifty.totalCreditCents).toBe(28750);

    const custom = quoteApiTopup(99.99);
    expect(custom.bonusBps).toBe(600);
    expect(custom.bonusCents).toBe(599);
    expect(custom.totalCreditCents).toBe(10598);
  });

  it('honours custom fee settings and parses env safely', () => {
    const custom = quoteApiTopup(5, { percentBps: 300, fixedCents: 20 });
    expect(custom.chargedCents).toBeGreaterThan(500 + 20);
    expect(parseStripeFeeConfig('350', '25')).toEqual({ percentBps: 350, fixedCents: 25 });
    expect(parseStripeFeeConfig(undefined, undefined)).toEqual({ percentBps: 290, fixedCents: 30 });
    expect(parseStripeFeeConfig('nope', '-5')).toEqual({ percentBps: 290, fixedCents: 30 });
  });

  it('formats micro-dollars for display', () => {
    expect(formatUsdMicros(1_000_000)).toBe('$1.00');
    expect(formatUsdMicros(10_000)).toBe('$0.01');
    expect(formatUsdMicros(460_000)).toBe('$0.46');
    expect(formatUsdMicros(0)).toBe('$0.00');
  });
});

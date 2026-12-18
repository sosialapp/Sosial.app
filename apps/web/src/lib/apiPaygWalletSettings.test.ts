import { describe, expect, it } from 'vitest';
import { parsePaygWalletSettings, usdMicrosToInput } from './apiPaygWalletSettings';

describe('PAYG wallet settings', () => {
  it('parses auto top-up and spend limits into micro-dollars', () => {
    const parsed = parsePaygWalletSettings({
      autoTopupEnabled: true,
      autoTopupThresholdUsd: 10,
      autoTopupAmountUsd: 25,
      dailySpendCapUsd: 5,
      monthlySpendCapUsd: 100.5,
    });
    expect(parsed).toEqual({
      ok: true,
      data: {
        autoTopupEnabled: true,
        autoTopupThresholdMicros: 10_000_000,
        autoTopupAmountMicros: 25_000_000,
        dailySpendCapMicros: 5_000_000,
        monthlySpendCapMicros: 100_500_000,
      },
    });
  });

  it('accepts blank optional spend limits', () => {
    const parsed = parsePaygWalletSettings({
      autoTopupEnabled: false,
      autoTopupThresholdUsd: 5,
      autoTopupAmountUsd: 25,
      dailySpendCapUsd: '',
      monthlySpendCapUsd: null,
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.data.dailySpendCapMicros).toBeNull();
      expect(parsed.data.monthlySpendCapMicros).toBeNull();
    }
  });

  it('rejects amounts below the $2 top-up minimum', () => {
    const parsed = parsePaygWalletSettings({
      autoTopupEnabled: true,
      autoTopupThresholdUsd: 0.5,
      autoTopupAmountUsd: 1.99,
    });
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).toMatch(/between \$2/);
  });

  it('requires the top-up amount to be greater than the threshold', () => {
    const parsed = parsePaygWalletSettings({
      autoTopupEnabled: true,
      autoTopupThresholdUsd: 25,
      autoTopupAmountUsd: 25,
    });
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).toMatch(/greater than the threshold/);
  });

  it('rejects more than two decimals and negative caps', () => {
    expect(parsePaygWalletSettings({
      autoTopupEnabled: true,
      autoTopupThresholdUsd: 5,
      autoTopupAmountUsd: 10.005,
    }).ok).toBe(false);
    expect(parsePaygWalletSettings({
      autoTopupEnabled: true,
      autoTopupThresholdUsd: 5,
      autoTopupAmountUsd: 10,
      dailySpendCapUsd: -1,
    }).ok).toBe(false);
  });

  it('formats micro-dollars back into compact inputs', () => {
    expect(usdMicrosToInput(5_000_000)).toBe('5');
    expect(usdMicrosToInput(2_550_000)).toBe('2.55');
    expect(usdMicrosToInput(null)).toBe('');
  });
});

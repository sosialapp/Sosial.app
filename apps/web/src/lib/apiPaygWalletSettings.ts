import { API_TOPUP_MAX_USD, API_TOPUP_MIN_USD } from './apiPaygFees';

export const PAYG_MICROS_PER_USD = 1_000_000;
export const PAYG_MICROS_PER_CENT = 10_000;

export interface PaygWalletSettingsInput {
  autoTopupEnabled: boolean;
  autoTopupThresholdMicros: number;
  autoTopupAmountMicros: number;
  dailySpendCapMicros: number | null;
  monthlySpendCapMicros: number | null;
}

function parseCents(value: unknown): number | null | 'invalid' {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    const s = value.trim();
    if (!s) return null;
    const n = Number(s);
    if (!Number.isFinite(n)) return 'invalid';
    const cents = Math.round(n * 100);
    if (Math.abs(n * 100 - cents) > 1e-6) return 'invalid';
    return cents;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'invalid';
  const cents = Math.round(value * 100);
  if (Math.abs(value * 100 - cents) > 1e-6) return 'invalid';
  return cents;
}

function centsToMicros(cents: number): number {
  return cents * PAYG_MICROS_PER_CENT;
}

/**
 * Validate the auto top-up and spend cap form. Amounts arrive in USD with at
 * most two decimals and are stored in micro-dollars.
 */
export function parsePaygWalletSettings(
  body: unknown,
): { ok: true; data: PaygWalletSettingsInput } | { ok: false; error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Body must be a JSON object.' };
  }
  const b = body as Record<string, unknown>;
  const enabled = b.autoTopupEnabled === true;

  const thresholdRaw = b.autoTopupThresholdUsd;
  const thresholdCents = parseCents(thresholdRaw ?? 0);
  if (thresholdCents === 'invalid' || thresholdCents === null) {
    return { ok: false, error: 'Auto top-up threshold must be an amount in USD with at most 2 decimals.' };
  }
  if (thresholdCents < 0 || thresholdCents > API_TOPUP_MAX_USD * 100) {
    return { ok: false, error: `Auto top-up threshold must be between $0 and $${API_TOPUP_MAX_USD}.` };
  }

  const amountCents = parseCents(b.autoTopupAmountUsd);
  if (amountCents === 'invalid' || amountCents === null) {
    return { ok: false, error: 'Auto top-up amount must be an amount in USD with at most 2 decimals.' };
  }
  if (amountCents < API_TOPUP_MIN_USD * 100 || amountCents > API_TOPUP_MAX_USD * 100) {
    return { ok: false, error: `Auto top-up amount must be between $${API_TOPUP_MIN_USD} and $${API_TOPUP_MAX_USD}.` };
  }
  if (amountCents <= thresholdCents) {
    return { ok: false, error: 'Auto top-up amount must be greater than the threshold.' };
  }

  const dailyCents = parseCents(b.dailySpendCapUsd);
  if (dailyCents === 'invalid') {
    return { ok: false, error: 'Daily spend limit must be a USD amount with at most 2 decimals, or blank for no limit.' };
  }
  if (dailyCents !== null && (dailyCents < 0 || dailyCents > API_TOPUP_MAX_USD * 100)) {
    return { ok: false, error: `Daily spend limit must be between $0 and $${API_TOPUP_MAX_USD}.` };
  }

  const monthlyCents = parseCents(b.monthlySpendCapUsd);
  if (monthlyCents === 'invalid') {
    return { ok: false, error: 'Monthly spend limit must be a USD amount with at most 2 decimals, or blank for no limit.' };
  }
  if (monthlyCents !== null && (monthlyCents < 0 || monthlyCents > API_TOPUP_MAX_USD * 100)) {
    return { ok: false, error: `Monthly spend limit must be between $0 and $${API_TOPUP_MAX_USD}.` };
  }

  return {
    ok: true,
    data: {
      autoTopupEnabled: enabled,
      autoTopupThresholdMicros: centsToMicros(thresholdCents),
      autoTopupAmountMicros: centsToMicros(amountCents),
      dailySpendCapMicros: dailyCents === null ? null : centsToMicros(dailyCents),
      monthlySpendCapMicros: monthlyCents === null ? null : centsToMicros(monthlyCents),
    },
  };
}

export function usdMicrosToInput(micros: number | null | undefined): string {
  if (micros === null || micros === undefined) return '';
  const n = micros / PAYG_MICROS_PER_USD;
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

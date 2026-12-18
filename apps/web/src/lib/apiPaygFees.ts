/**
 * Paid API wallet fee math. Pure, no server imports, so vitest can cover it.
 *
 * Stripe charges a percentage + fixed fee on the full amount the buyer pays.
 * To make sure the wallet receives the exact credit amount, gross up so the
 * processing fee covers its own percentage too:
 *
 *   total = credit + fixed + ceil(total * percent)
 *
 * Solved iteratively in integer cents. Example at 2.9% + $0.30:
 *   $2 credit -> $2.37 total, $0.37 fee
 *   $5 credit -> $5.46 total, $0.46 fee
 *   $10 credit -> $10.61 total, $0.61 fee
 */

export const MICROS_PER_USD = 1_000_000;
export const MICROS_PER_CENT = 10_000;

/** Suggested preset credits. Custom amounts are also allowed. */
export const API_TOPUP_AMOUNTS_USD = [10, 25, 50, 100, 250] as const;
export type ApiTopupAmountUsd = (typeof API_TOPUP_AMOUNTS_USD)[number];

/** Wallet top-up bounds in USD. Minimum is $2; amounts can use up to 2 decimals. */
export const API_TOPUP_MIN_USD = 2;
export const API_TOPUP_MAX_USD = 10_000;

/** Top-up bonus tiers, based on the credit amount before processing fee. */
export const API_TOPUP_BONUS_TIERS = [
  { creditUsd: 25, bonusBps: 300 },
  { creditUsd: 50, bonusBps: 600 },
  { creditUsd: 100, bonusBps: 1000 },
  { creditUsd: 250, bonusBps: 1500 },
] as const;

/** Bonus basis points for a top-up credit amount, e.g. $100 -> 1000 (10%). */
export function apiTopupBonusBps(amountUsd: number): number {
  if (!Number.isFinite(amountUsd)) return 0;
  const cents = Math.round(amountUsd * 100);
  let bps = 0;
  for (const tier of API_TOPUP_BONUS_TIERS) {
    if (cents >= tier.creditUsd * 100) bps = tier.bonusBps;
  }
  return bps;
}

export interface StripeFeeConfig {
  /** Percentage fee in basis points (290 = 2.9%). */
  percentBps: number;
  /** Fixed fee in cents ($0.30 = 30). */
  fixedCents: number;
}

export interface ApiTopupQuote {
  amountUsd: number;
  creditCents: number;
  /** Bonus credit in cents, added on top of paid credit. */
  bonusCents: number;
  bonusBps: number;
  feeCents: number;
  chargedCents: number;
  creditMicros: number;
  bonusMicros: number;
  /** Paid credit plus bonus credit, what the wallet receives. */
  totalCreditCents: number;
  totalCreditMicros: number;
  feeMicros: number;
  chargedMicros: number;
  percentBps: number;
  fixedCents: number;
}

/** Default fallback config. Production reads the real values from env. */
export const DEFAULT_STRIPE_FEE_CONFIG: StripeFeeConfig = {
  percentBps: 290,
  fixedCents: 30,
};

/** Validate a USD top-up amount and return integer cents, or null if invalid. */
export function apiTopupCents(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const cents = Math.round(value * 100);
  if (Math.abs(value * 100 - cents) > 1e-6) return null;
  if (cents < API_TOPUP_MIN_USD * 100 || cents > API_TOPUP_MAX_USD * 100) return null;
  return cents;
}

export function isValidApiTopupAmount(value: unknown): value is number {
  return apiTopupCents(value) !== null;
}

export function isPresetApiTopupAmount(value: unknown): value is ApiTopupAmountUsd {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    (API_TOPUP_AMOUNTS_USD as readonly number[]).includes(value)
  );
}

/**
 * Parse `STRIPE_FEE_PERCENT_BPS` / `STRIPE_FEE_FIXED_CENTS`. Invalid or missing
 * values fall back to the safe default instead of throwing inside checkout.
 */
export function parseStripeFeeConfig(
  rawPercent: string | undefined,
  rawFixed: string | undefined,
): StripeFeeConfig {
  const bps = Number(rawPercent);
  const fixed = Number(rawFixed);
  const percentBps =
    Number.isFinite(bps) && bps >= 0 && bps < 10_000
      ? Math.floor(bps)
      : DEFAULT_STRIPE_FEE_CONFIG.percentBps;
  const fixedCents =
    Number.isFinite(fixed) && fixed >= 0
      ? Math.floor(fixed)
      : DEFAULT_STRIPE_FEE_CONFIG.fixedCents;
  return { percentBps, fixedCents };
}

/** Gross-up quote for one wallet top-up. Throws when the amount is invalid. */
export function quoteApiTopup(
  amountUsd: unknown,
  config: StripeFeeConfig = DEFAULT_STRIPE_FEE_CONFIG,
): ApiTopupQuote {
  const creditCents = apiTopupCents(amountUsd);
  if (creditCents === null) {
    throw new Error(
      `Top-up must be between $${API_TOPUP_MIN_USD} and $${API_TOPUP_MAX_USD}, with at most 2 decimals.`,
    );
  }
  const p = config.percentBps / 10_000;
  // Start with the naive fee, then let the percentage cover the fee itself.
  let totalCents = creditCents + config.fixedCents + Math.ceil(creditCents * p - 1e-9);
  for (let i = 0; i < 12; i += 1) {
    const feeCents = config.fixedCents + Math.ceil(totalCents * p - 1e-9);
    const next = creditCents + feeCents;
    if (next === totalCents) break;
    totalCents = next;
  }
  const feeCents = totalCents - creditCents;
  const bonusBps = apiTopupBonusBps(creditCents / 100);
  const bonusCents = Math.floor((creditCents * bonusBps) / 10_000);
  const totalCreditCents = creditCents + bonusCents;
  return {
    amountUsd: creditCents / 100,
    creditCents,
    bonusCents,
    bonusBps,
    feeCents,
    chargedCents: totalCents,
    creditMicros: creditCents * MICROS_PER_CENT,
    bonusMicros: bonusCents * MICROS_PER_CENT,
    totalCreditCents,
    totalCreditMicros: totalCreditCents * MICROS_PER_CENT,
    feeMicros: feeCents * MICROS_PER_CENT,
    chargedMicros: totalCents * MICROS_PER_CENT,
    percentBps: config.percentBps,
    fixedCents: config.fixedCents,
  };
}

/** Format micro-dollars. At least two decimals; more only when the amount needs them. */
export function formatUsdMicros(micros: number): string {
  const usd = micros / MICROS_PER_USD;
  if (usd === 0) return '$0.00';
  const trimmed = usd.toFixed(6).replace(/\.?0+$/, '');
  const [whole, fraction = ''] = trimmed.split('.');
  return `$${whole}.${fraction.padEnd(2, '0').slice(0, Math.max(2, fraction.length))}`;
}

export function formatUsdCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

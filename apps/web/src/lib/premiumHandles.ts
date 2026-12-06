/**
 * Premium handles (Sosial Pages phase 5, slice 1): handles Sosial reserves
 * and sells for a one-time price (p194). Pure: shared by the editor, the
 * checkout route, the admin console and the tests. The rules themselves
 * (who may use a handle, holds, completing a sale) live in the database.
 */

/** Where a premium handle stands for the workspace asking (premium_handle_info). */
export type PremiumState = 'available' | 'held' | 'yours' | 'sold';

export interface PremiumInfo {
  handle: string;
  price_cents: number;
  currency: string;
  state: PremiumState;
}

/** Currencies the admin can price in (Stripe takes all of these in cents/sen). */
export const PREMIUM_CURRENCIES = ['usd', 'myr', 'sgd', 'eur', 'gbp'] as const;

/** "$49" / "MYR 49.50" for a price in the currency's smallest unit. */
export function formatPrice(cents: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en', {
      style: 'currency',
      currency: currency.toUpperCase(),
      minimumFractionDigits: cents % 100 ? 2 : 0,
      maximumFractionDigits: 2,
    }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency.toUpperCase()}`;
  }
}

/** A price typed by an admin ("49", "49.50") in cents, or null when it isn't one. */
export function parsePrice(raw: string): number | null {
  const s = raw.trim().replace(/,/g, '');
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(s)) return null;
  const cents = Math.round(Number(s) * 100);
  return cents >= 100 ? cents : null;
}

/** premium_handle_info's answer, checked (null = not a premium handle). */
export function readPremiumInfo(raw: unknown): PremiumInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const states: PremiumState[] = ['available', 'held', 'yours', 'sold'];
  if (typeof r.handle !== 'string' || typeof r.price_cents !== 'number' || typeof r.currency !== 'string' || !states.includes(r.state as PremiumState)) return null;
  return { handle: r.handle, price_cents: r.price_cents, currency: r.currency, state: r.state as PremiumState };
}

/** What the editor says about a premium handle. */
export function premiumMessage(info: PremiumInfo): string {
  const price = formatPrice(info.price_cents, info.currency);
  switch (info.state) {
    case 'yours':
      return `@${info.handle} is yours.`;
    case 'sold':
      return 'That name is taken. Try another.';
    case 'held':
      return `@${info.handle} is a premium handle (${price}), and someone is buying it right now. Try again in a few minutes.`;
    default:
      return `@${info.handle} is a premium handle: ${price}, paid once. It stays yours, and your page moves to it as soon as you pay.`;
  }
}

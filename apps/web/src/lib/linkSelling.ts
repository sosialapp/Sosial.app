import type { PlanKey } from './billing/plans';

/**
 * Selling on link pages (p200): the rules, in one pure place, so the editor,
 * the checkout route, the webhook and the tests agree.
 *
 * Buyers pay the seller's own Stripe account (Stripe Connect, direct charge).
 * Sosial's cut is an application fee on each charge, a share of the sale set
 * by the seller's plan. Every plan can sell; paid plans pay less per sale.
 */

/** Sosial's fee per sale, in basis points (350 = 3.5%). Null would mean "can't sell". */
export const SELL_FEE_BPS: Record<PlanKey, number | null> = {
  free: 800,
  solo: 350,
  team: 200,
  business: 100,
  // Same as Business until Ultimate's own rate is decided.
  ultimate: 100,
};

export function canSell(plan: PlanKey): boolean {
  return SELL_FEE_BPS[plan] !== null;
}

/** The fee on one sale, in the currency's smallest unit (rounded to the nearest unit). */
export function sellFee(plan: PlanKey, amount: number): number {
  const bps = SELL_FEE_BPS[plan];
  if (bps === null || !Number.isFinite(amount) || amount <= 0) return 0;
  return Math.round((amount * bps) / 10000);
}

/** "3.5%" for the fee note in the editor. */
export function feeLabel(plan: PlanKey): string {
  const bps = SELL_FEE_BPS[plan];
  return bps === null ? '' : `${(bps / 100).toString()}%`;
}

/** Currencies a product can be priced in (Stripe takes all of them). */
export const SELL_CURRENCIES = [
  'usd', 'eur', 'gbp', 'myr', 'sgd', 'idr', 'thb', 'php', 'vnd', 'aud', 'nzd', 'cad', 'jpy', 'krw', 'hkd', 'inr', 'aed', 'chf', 'sek', 'nok', 'dkk', 'pln', 'brl', 'mxn',
] as const;
export type SellCurrency = (typeof SELL_CURRENCIES)[number];

/** Currencies Stripe counts in whole units (no cents). */
const ZERO_DECIMAL = new Set(['bif', 'clp', 'djf', 'gnf', 'jpy', 'kmf', 'krw', 'mga', 'pyg', 'rwf', 'ugx', 'vnd', 'vuv', 'xaf', 'xof', 'xpf']);

export const isZeroDecimal = (currency: string) => ZERO_DECIMAL.has(currency.toLowerCase());

/** "49.90" in MYR → 4990; "1500" in JPY → 1500. Null when it isn't a price. */
export function toMinor(text: string, currency: string): number | null {
  const t = text.trim().replace(/[,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  if (isZeroDecimal(currency)) return t.includes('.') ? null : Number(t);
  const [whole, frac = ''] = t.split('.');
  return Number(whole) * 100 + Number(frac.padEnd(2, '0'));
}

/** 4990 MYR → "49.90" (what the price field shows while editing). */
export function fromMinor(amount: number, currency: string): string {
  if (isZeroDecimal(currency)) return String(amount);
  return (amount / 100).toFixed(2);
}

/** 4990 MYR → "MYR 49.90", the price visitors see. */
export function formatPrice(amount: number, currency: string): string {
  return `${currency.toUpperCase()} ${fromMinor(amount, currency)}`;
}

/** Stripe's floor is about 50 US cents; this keeps every currency above it. */
const MIN_MINOR: Record<string, number> = { jpy: 100, krw: 1000, vnd: 15000, idr: 10000, inr: 5000, thb: 2000, php: 3000, huf: 20000 };
export const minAmount = (currency: string) => MIN_MINOR[currency.toLowerCase()] ?? 100;
/** A sane ceiling for one link page sale (999,999.99 in two-decimal currencies). */
const MAX_MINOR = 99_999_999;

/** A product's selling settings (link_blocks.data.sell). */
export interface ProductSell {
  /** In the currency's smallest unit. */
  amount: number;
  currency: SellCurrency;
  /** Ask the buyer for a shipping address. */
  ship?: true;
  /**
   * Digital goods: where the buyer goes after paying (a download or a
   * private page). Never sent to visitors; the server reveals it to a buyer
   * whose payment it has checked.
   */
  delivery?: string;
  /** Digital goods: files uploaded to Sosial (link_files), up to MAX_SELL_FILES. Buyers only, like delivery. */
  files?: SellFile[];
}

/** A file a buyer downloads after paying (the row lives in link_files). */
export interface SellFile {
  id: string;
  name: string;
  /** Bytes. */
  size: number;
}

/** Files one product can deliver. */
export const MAX_SELL_FILES = 5;

const MB = 1024 * 1024;
const GB = 1024 * MB;
/** The largest single file each plan can sell. */
export const SELL_FILE_MAX: Record<PlanKey, number> = { free: 100 * MB, solo: 1 * GB, team: 5 * GB, business: 10 * GB, ultimate: 10 * GB };

/** 1536 → "1.5 KB", 5368709120 → "5 GB". */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 1024) return `${Math.max(0, Math.round(n || 0))} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) { v /= 1024; u += 1; }
  return `${v >= 10 ? Math.round(v) : Math.round(v * 10) / 10} ${units[u]}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function cleanFiles(raw: unknown): SellFile[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: SellFile[] = [];
  for (const f of raw) {
    if (!f || typeof f !== 'object') continue;
    const r = f as Record<string, unknown>;
    const id = typeof r.id === 'string' ? r.id.toLowerCase() : '';
    if (!UUID.test(id) || seen.has(id)) continue;
    const name = typeof r.name === 'string' ? r.name.trim().slice(0, 200) : '';
    const size = typeof r.size === 'number' && Number.isFinite(r.size) && r.size > 0 ? Math.floor(r.size) : 0;
    seen.add(id);
    out.push({ id, name: name || 'File', size });
    if (out.length >= MAX_SELL_FILES) break;
  }
  return out;
}

const HTTPS = /^https?:\/\/[^\s]+$/i;

/** Keep a well-formed sell setting, or nothing. */
export function cleanSell(raw: unknown): ProductSell | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const currency = typeof r.currency === 'string' ? r.currency.toLowerCase() : '';
  if (!(SELL_CURRENCIES as readonly string[]).includes(currency)) return undefined;
  const amount = typeof r.amount === 'number' && Number.isInteger(r.amount) ? r.amount : NaN;
  if (!(amount >= minAmount(currency) && amount <= MAX_MINOR)) return undefined;
  const delivery = typeof r.delivery === 'string' ? r.delivery.trim().slice(0, 2000) : '';
  const files = cleanFiles(r.files);
  return {
    amount,
    currency: currency as SellCurrency,
    ...(r.ship === true ? { ship: true as const } : {}),
    ...(delivery && HTTPS.test(delivery) ? { delivery } : {}),
    ...(files.length ? { files } : {}),
  };
}

/** Why a sell setting can't save, or null (the editor's message). */
export function sellProblem(priceText: string, currency: string): string | null {
  const amount = toMinor(priceText, currency);
  if (amount === null) return isZeroDecimal(currency) ? 'Enter the price as a whole number, e.g. 1500.' : 'Enter the price as a number, e.g. 49.90.';
  if (amount < minAmount(currency)) return `The lowest price is ${formatPrice(minAmount(currency), currency)}.`;
  if (amount > MAX_MINOR) return 'That price is too high for one sale.';
  return null;
}

/** What visitors may see of a sell setting: the delivery link and files stay on the server. */
export function publicSell(sell: ProductSell | undefined): ProductSell | undefined {
  if (!sell) return undefined;
  const { delivery: _hidden, files: _files, ...rest } = sell;
  void _hidden;
  void _files;
  return rest;
}

/**
 * Countries a seller can connect from (Stripe Connect accounts). Stripe
 * decides in the end: an unsupported one is refused when the account is made.
 */
export const SELLER_COUNTRIES: { code: string; name: string }[] = [
  { code: 'MY', name: 'Malaysia' }, { code: 'SG', name: 'Singapore' }, { code: 'TH', name: 'Thailand' },
  { code: 'ID', name: 'Indonesia' }, { code: 'PH', name: 'Philippines' }, { code: 'JP', name: 'Japan' },
  { code: 'HK', name: 'Hong Kong' }, { code: 'IN', name: 'India' }, { code: 'AU', name: 'Australia' },
  { code: 'NZ', name: 'New Zealand' }, { code: 'AE', name: 'United Arab Emirates' }, { code: 'US', name: 'United States' },
  { code: 'CA', name: 'Canada' }, { code: 'MX', name: 'Mexico' }, { code: 'BR', name: 'Brazil' },
  { code: 'GB', name: 'United Kingdom' }, { code: 'IE', name: 'Ireland' }, { code: 'FR', name: 'France' },
  { code: 'DE', name: 'Germany' }, { code: 'NL', name: 'Netherlands' }, { code: 'BE', name: 'Belgium' },
  { code: 'ES', name: 'Spain' }, { code: 'IT', name: 'Italy' }, { code: 'PT', name: 'Portugal' },
  { code: 'AT', name: 'Austria' }, { code: 'CH', name: 'Switzerland' }, { code: 'SE', name: 'Sweden' },
  { code: 'NO', name: 'Norway' }, { code: 'DK', name: 'Denmark' }, { code: 'FI', name: 'Finland' },
  { code: 'PL', name: 'Poland' },
];
export const isSellerCountry = (code: string) => SELLER_COUNTRIES.some((c) => c.code === code);

/** Where a product with "ask for a shipping address" can ship (Stripe Checkout's list). */
export const SHIP_COUNTRIES = [
  ...SELLER_COUNTRIES.map((c) => c.code),
  'BN', 'KH', 'LA', 'MM', 'VN', 'TW', 'KR', 'CN', 'MO', 'LK', 'BD', 'PK', 'NP', 'SA', 'QA', 'KW', 'BH', 'OM', 'TR', 'IL', 'EG', 'ZA', 'NG', 'KE',
  'AR', 'CL', 'CO', 'PE', 'CZ', 'GR', 'HU', 'RO', 'LU',
] as const;

/** A seller account is ready when Stripe lets it take payments. */
export interface SellerStatus {
  connected: boolean;
  ready: boolean;
  country?: string;
  /** Sent through Stripe's form but Stripe still checking. */
  submitted?: boolean;
}

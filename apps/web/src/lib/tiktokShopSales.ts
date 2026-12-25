/** TikTok Shop orders and commission (p331): shapes the route and the screens share. */

export interface ShopSale {
  currency: string;
  /** Paid orders, refunded ones included. */
  orders: number;
  items: number;
  /** Returned or refunded items, out of `items`. */
  returned: number;
  /** Commission still to be settled. */
  expected: number;
  /** Commission TikTok has settled. */
  earned: number;
}

export interface ShopContentSale extends ShopSale {
  channelId: string;
  /** VIDEO, LIVE or OTHER. */
  type: string;
  /** The TikTok video; "" for anything that isn't one. */
  videoId: string;
}

export interface ShopSalesLogin {
  channelId: string;
  username: string;
  /** Last time orders were read; null before the first time. */
  syncedAt: string | null;
  problem: 'reconnect' | 'refused' | null;
  /** The account has more orders than Sosial could read. */
  partial: boolean;
}

export interface ShopSales {
  logins: ShopSalesLogin[];
  /** One per currency: amounts in different currencies never add up. */
  totals: ShopSale[];
  content: ShopContentSale[];
}

export const NO_SHOP_SALES: ShopSales = { logins: [], totals: [], content: [] };

const num = (v: unknown): number => Number(v) || 0;

/** Rows of tiktok_shop_sales(). */
export function readSales(rows: Record<string, unknown>[]): Pick<ShopSales, 'totals' | 'content'> {
  const totals: ShopSale[] = [];
  const content: ShopContentSale[] = [];
  for (const r of rows) {
    const sale: ShopSale = {
      currency: String(r.currency ?? ''),
      orders: num(r.orders),
      items: num(r.items),
      returned: num(r.returned),
      expected: num(r.expected),
      earned: num(r.earned),
    };
    if (r.is_total) totals.push(sale);
    else content.push({ ...sale, channelId: String(r.channel_id ?? ''), type: String(r.content_type ?? ''), videoId: String(r.content_id ?? '') });
  }
  return { totals, content };
}

export function moneyLabel(amount: number, currency: string, locale: string): string {
  try {
    // A plain space, so a narrow box breaks after the currency, not inside the number.
    return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(amount).replace(/\u00a0/g, ' ');
  } catch {
    return `${currency} ${amount.toFixed(2)}`.trim();
  }
}

export function salesUrl(q: { channels: string[]; from?: number; to?: number; videos?: string[] }): string {
  const p = new URLSearchParams({ channels: q.channels.join(',') });
  if (q.from !== undefined) p.set('from', new Date(q.from).toISOString());
  if (q.to !== undefined) p.set('to', new Date(q.to).toISOString());
  if (q.videos) p.set('videos', q.videos.join(','));
  return `/api/tiktok-shop/sales?${p}`;
}

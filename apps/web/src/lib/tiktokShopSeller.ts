/** TikTok Shop seller stats (p332): shapes the route and the screens share, and TikTok's date rules. */

/** One shop of a seller login, as stored. The cipher never leaves the server. */
export interface SellerShop {
  id: string;
  name: string;
  region: string;
  cipher: string;
}

export interface SellerShopStatus {
  sellerId: string;
  id: string;
  name: string;
  region: string;
  expired: boolean;
}

export interface SellerStatus {
  enabled: boolean;
  canManage: boolean;
  shops: SellerShopStatus[];
}

/** Null where TikTok sent no number: that is not the same as zero. */
export interface ShopVideoTotals {
  views: number | null;
  clicks: number | null;
  orders: number | null;
  items: number | null;
  sales: number | null;
  currency: string;
}

export interface ShopVideoStat extends ShopVideoTotals {
  id: string;
  title: string;
  username: string;
}

export interface SellerStats {
  totals: ShopVideoTotals | null;
  videos: ShopVideoStat[];
  /** Last day TikTok has counted, YYYY-MM-DD. */
  countedTo: string | null;
  /** The dates asked for start before TikTok's oldest day. */
  cut: boolean;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' ? (v as Obj) : {});
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const num = (v: unknown): number | null => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

export const readShops = (data: unknown): SellerShop[] =>
  list(obj(data).shops)
    .map((s) => ({ id: str(s.id), name: str(s.name), region: str(s.region), cipher: str(s.cipher) }))
    .filter((s) => s.id && s.cipher);

/* ---------------------------------- dates --------------------------------- */

const DAY = 86_400_000;
export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ms = (day: string): number => Date.parse(`${day}T00:00:00Z`);
const day = (t: number): string => new Date(t).toISOString().slice(0, 10);

/** TikTok's oldest start date. */
export const LOOKBACK_DAYS = 180;

const ZONES: Record<string, string> = {
  MY: 'Asia/Kuala_Lumpur', SG: 'Asia/Singapore', PH: 'Asia/Manila', TH: 'Asia/Bangkok', VN: 'Asia/Ho_Chi_Minh',
  ID: 'Asia/Jakarta', JP: 'Asia/Tokyo', GB: 'Europe/London', IE: 'Europe/Dublin', US: 'America/Los_Angeles',
  MX: 'America/Mexico_City', BR: 'America/Sao_Paulo', DE: 'Europe/Berlin', FR: 'Europe/Paris', IT: 'Europe/Rome', ES: 'Europe/Madrid',
};

/** Today where the shop is: TikTok reads every date in the shop's time zone. */
export const shopToday = (region: string, now = Date.now()): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: ZONES[region] ?? 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

export interface ShopDates {
  start: string;
  /** Not included. */
  end: string;
}

/** The asked days (both included) as TikTok accepts them: finished days of the last 180. Null when none is left. */
export function shopDates(from: string, to: string, today: string): (ShopDates & { cut: boolean }) | null {
  const oldest = ms(today) - (LOOKBACK_DAYS - 1) * DAY;
  const start = Math.max(ms(from), oldest);
  const end = Math.min(ms(to) + DAY, ms(today));
  return start < end ? { start: day(start), end: day(end), cut: ms(from) < oldest } : null;
}

/** TikTok answers only so many days at a time. */
export function splitDates({ start, end }: ShopDates, days: number): ShopDates[] {
  const out: ShopDates[] = [];
  for (let t = ms(start); t < ms(end); t += days * DAY) out.push({ start: day(t), end: day(Math.min(t + days * DAY, ms(end))) });
  return out;
}

/* --------------------------------- answers -------------------------------- */

const add = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : a + b);
/** Money in whole cents, so parts never add up to 0.30000000000000004. */
const addMoney = (a: number | null, b: number | null): number | null => {
  const sum = add(a, b);
  return sum === null ? null : Math.round(sum * 100) / 100;
};

export const addStats = <T extends ShopVideoTotals>(a: T, b: ShopVideoTotals): T => ({
  ...a,
  views: add(a.views, b.views),
  clicks: add(a.clicks, b.clicks),
  orders: add(a.orders, b.orders),
  items: add(a.items, b.items),
  sales: addMoney(a.sales, b.sales),
  currency: a.currency || b.currency,
});

const money = (v: unknown): { sales: number | null; currency: string } => ({ sales: num(obj(v).amount), currency: str(obj(v).currency) });

/** shop_videos/overview_performance: every video that links the shop's products. */
export function readOverview(data: unknown): ShopVideoTotals | null {
  const parts = list(obj(obj(data).performance).intervals).map((i): ShopVideoTotals => ({
    views: num(i.video_views),
    clicks: num(i.product_clicks),
    orders: num(i.video_attributed_sku_orders),
    items: null,
    ...money(i.video_attributed_gmv),
  }));
  return parts.length ? parts.reduce(addStats) : null;
}

/** shop_videos/performance: one row per video. */
export const readVideoList = (data: unknown): ShopVideoStat[] =>
  list(obj(data).videos)
    .map((v) => ({
      id: str(v.id),
      title: str(v.title).trim(),
      username: (str(v.username) || str(obj(v.creator).user_name)).replace(/^@+/, ''),
      views: num(v.views),
      clicks: num(v.product_clicks),
      orders: num(v.sku_orders),
      items: num(v.items_sold),
      ...money(v.attributed_gmv ?? v.gmv),
    }))
    .filter((v) => v.id);

/** shop_videos/batch_performance: the asked videos, without the ones that are not this shop's. */
export const readVideoBatch = (data: unknown): ShopVideoStat[] =>
  list(obj(data).videos).flatMap((v) => {
    const parts = list(obj(v.performance).intervals);
    if (str(obj(v.error).code) || !parts.length) return [];
    const video = obj(v.video);
    const base = { id: str(v.video_id) || str(video.id), title: str(video.title).trim(), username: str(video.username).replace(/^@+/, '') };
    return [
      parts
        .map((i): ShopVideoStat => {
          const s = obj(obj(i.sales).overall);
          return { ...base, views: num(obj(i.traffic).views), clicks: num(s.product_clicks), orders: null, items: num(s.items_sold), ...money(s.gmv) };
        })
        .reduce(addStats),
    ];
  });

/** The same video over several date parts, best seller first, then most clicked. */
export function mergeVideos(rows: ShopVideoStat[]): ShopVideoStat[] {
  const by = new Map<string, ShopVideoStat>();
  for (const r of rows) {
    const had = by.get(r.id);
    by.set(r.id, had ? addStats(had, r) : r);
  }
  return [...by.values()].sort((a, b) => (b.sales ?? 0) - (a.sales ?? 0) || (b.clicks ?? 0) - (a.clicks ?? 0) || (b.views ?? 0) - (a.views ?? 0));
}

export const latestDay = (data: unknown): string | null => {
  const d = str(obj(data).latest_available_date);
  return DAY_RE.test(d) ? d : null;
};

import type { BlockLayout, PageTab } from './linkLayout';
import type { BlockStyle } from './linkBlockStyle';
import type { LinkBlock } from './linkPage';
import { cleanSell, formatPrice, type ProductSell } from './linkSelling';
import { detectLink, normalizeUrl } from './linkUrls';

/**
 * The block registry (Sosial Pages phase 1, slice 3): what each kind of link
 * page block is, in one place. Pure, so the editor, the public page, the
 * release schema and the tests all read the same definitions.
 *
 * A kind has three parts, kept apart because they run in different places:
 *   here                             definition: label, fields, data, checks
 *   components/linkBlocks/views      how it renders (server)
 *   components/linkBlocks/editors    its settings form (browser)
 * Each is a Record over BLOCK_KINDS, so a new kind doesn't compile until all
 * three have it. The database's kind list must match too (p185, p190-p192; tested).
 */

export const BLOCK_KINDS = ['link', 'product', 'embed', 'header', 'social', 'faq', 'dropdown', 'flip', 'banner', 'video', 'collection', 'image'] as const;
export type LinkBlockKind = (typeof BLOCK_KINDS)[number];

export type FlipSide = 'text' | 'image';
/** Banner (phase 4, slice 2): a coloured strip with words, or a picture with words over it. */
export type BannerLook = 'text' | 'image';
/** A label that tells visitors a banner is paid for. */
export type BannerTag = 'ad' | 'sponsored';
export const BANNER_TAGS: { value: BannerTag; label: string }[] = [
  { value: 'sponsored', label: 'Sponsored' },
  { value: 'ad', label: 'Ad' },
];
export const BANNER_CTA_MAX = 30;
/** Video (phase 4, slice 3): the clip's shape. */
export const VIDEO_ASPECTS = [
  { value: '16:9', label: 'Wide', css: '16 / 9' },
  { value: '9:16', label: 'Tall', css: '9 / 16' },
  { value: '1:1', label: 'Square', css: '1 / 1' },
  { value: '4:5', label: 'Portrait', css: '4 / 5' },
] as const;
export type VideoAspect = (typeof VIDEO_ASPECTS)[number]['value'];
/** A countdown can end at most this far ahead (and no earlier than 2020). */
const COUNTDOWN_MAX_MS = 3 * 365 * 24 * 3600 * 1000;
export interface FaqItem { q: string; a: string }
export interface DropdownItem { title: string; url: string }
/** One product in a collection (phase 4, slice 4). */
export interface ShopItem {
  title: string;
  /** As the seller writes it ("RM49"); `was` is the price before a sale. */
  price: string;
  was?: string;
  url: string;
  media_id?: string;
  /** Out of stock: shown, but not for sale. */
  sold?: true;
}
/** How a collection lays out its items ('row' is the carousel; the name predates it). */
export const SHOP_LAYOUTS = [
  { value: 'list', label: 'List' },
  { value: 'grid', label: 'Grid' },
  { value: 'row', label: 'Carousel' },
  { value: 'showcase', label: 'Showcase' },
] as const;
export type ShopLayout = (typeof SHOP_LAYOUTS)[number]['value'];
export const SHOP_CTA_MAX = 20;

/** A price as written ("RM49.90", "1.299,00 €") as a number, or null. */
export function priceNumber(text: string | undefined | null): number | null {
  const raw = String(text ?? '').replace(/[^\d.,]/g, '');
  if (!/\d/.test(raw)) return null;
  const lastDot = raw.lastIndexOf('.');
  const lastComma = raw.lastIndexOf(',');
  const dec = Math.max(lastDot, lastComma);
  // A separator with one or two digits after it is the decimal point; any other is grouping.
  const decimal = dec >= 0 && raw.length - dec - 1 <= 2 ? dec : -1;
  const whole = (decimal >= 0 ? raw.slice(0, decimal) : raw).replace(/[.,]/g, '');
  const frac = decimal >= 0 ? raw.slice(decimal + 1) : '';
  const n = Number(`${whole || '0'}.${frac || '0'}`);
  return Number.isFinite(n) ? n : null;
}

/** How much a sale takes off, in whole percent (the "-20%" badge), or null when it isn't a sale. */
export function salePct(price: string | undefined | null, was: string | undefined | null): number | null {
  const p = priceNumber(price);
  const w = priceNumber(was);
  if (p === null || w === null || w <= 0 || p >= w) return null;
  const pct = Math.round((1 - p / w) * 100);
  return pct >= 1 ? pct : null;
}
export interface LinkBlockData {
  /** faq */
  faq?: FaqItem[];
  /** dropdown */
  links?: DropdownItem[];
  /** flip: what each side shows. Text: title (front) / subtitle (back). Image: media_id / media2_id. */
  front?: FlipSide;
  back?: FlipSide;
  /** banner: its look, button words, countdown end (ISO time), disclosure label, and pinned above the header. */
  look?: BannerLook;
  cta?: string;
  ends?: string;
  tag?: BannerTag;
  pin?: 'top';
  /** video: its shape, and whether it plays itself as a silent loop (no controls). */
  aspect?: VideoAspect;
  loop?: true;
  /** collection: its items (links or products), how they're laid out, and the button's words. */
  items?: ShopItem[];
  shop?: ShopLayout;
  buy?: string;
  /** image: the picture's intrinsic size, so it can reserve its space. */
  media_width?: number;
  media_height?: number;
  /** social: an email address, so the icon opens the visitor's mail app. */
  email?: string;
  /** product: sold right on the page (Stripe checkout) instead of through a buy link (p200). */
  sell?: ProductSell;
}

export const BLOCK_ITEMS_MAX = 20;
export const FAQ_Q_MAX = 200;
export const FAQ_A_MAX = 1000;

/** The fields a save check can look at. */
export interface BlockFields {
  title: string;
  subtitle: string;
  media_id: string | null;
  media2_id: string | null;
}

/** A row as saved (link_blocks columns the editor writes). */
export interface BlockRow extends BlockFields {
  kind: LinkBlockKind;
  url: string | null;
  price: string;
  data: LinkBlockData;
  layout: BlockLayout;
  style: BlockStyle;
}

export interface BlockDef {
  /** What people call it ("Flip card"). */
  label: string;
  /** Where it shows: the icon row under the bio, or the page body. */
  zone: 'icons' | 'body';
  /** Takes a web address (the url column): true = must have one, 'optional' = may. */
  url: boolean | 'optional';
  /** The message when the title is required and empty; null = optional. */
  titleError: string | null;
  /** Visitors click through it, so the editor shows its click count. */
  clicks: boolean;
  /** Data a new, empty block starts with. */
  empty: () => LinkBlockData;
  /** Keep only what this kind uses, trimmed and capped (see cleanBlockData). */
  clean: (raw: Record<string, unknown>) => LinkBlockData;
  /** A check on top of the shared ones (url, title); the message, or null. */
  check?: (d: BlockFields, data: LinkBlockData) => string | null;
  /** Last touches to the row before saving. */
  finish?: (row: BlockRow, d: BlockFields, data: LinkBlockData) => BlockRow;
  /** The line under its title in the editor's list ('' = show the URL). */
  summary?: (b: LinkBlock) => string;
  /** Its size in a bento grid until the user picks one (unset = the whole row). */
  grid: BlockLayout;
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const none = () => ({});
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** A plain block: a button, a player or an icon, with no data of its own. */
const plain = (label: string, o: Partial<BlockDef> = {}): BlockDef => ({
  label, zone: 'body', url: true, titleError: null, clicks: true, empty: none, clean: none, grid: {}, ...o,
});

export const BLOCKS: Record<LinkBlockKind, BlockDef> = {
  link: plain('Link', { titleError: 'Give the button a title.', grid: { w: 1, h: 1 } }),
  product: {
    ...plain('Product', { titleError: 'Give the button a title.', grid: { w: 1, h: 2 } }),
    // A buy link, or sold right on the page (data.sell): one of the two (cleanBlock checks).
    url: 'optional',
    clean: (d) => {
      const sell = cleanSell(d.sell);
      return sell ? { sell } : {};
    },
    // Sold on the page: the price shown is the one charged, and there's no buy link.
    finish: (row, _d, data) => (data.sell ? { ...row, url: null, price: formatPrice(data.sell.amount, data.sell.currency) } : row),
  },
  embed: plain('Music / video'),
  social: {
    ...plain('Social icon', { zone: 'icons', url: 'optional' }),
    // An icon can point at a profile or at an email address. The address
    // lives in data.email because the url column only accepts http(s).
    clean: (d) => {
      const email = str(d.email, 200);
      return email ? { email } : {};
    },
    summary: (b) => b.data?.email ?? '',
  },
  header: plain('Title', { url: false, titleError: 'Give the header some text.', clicks: false }),

  faq: {
    label: 'FAQ',
    zone: 'body',
    grid: {},
    url: false,
    titleError: null,
    clicks: false,
    empty: () => ({ faq: [{ q: '', a: '' }] }),
    // Unanswered or blank questions are dropped.
    clean: (d) => ({
      faq: (Array.isArray(d.faq) ? d.faq : [])
        .map((x) => ({ q: str(x?.q, FAQ_Q_MAX), a: str(x?.a, FAQ_A_MAX) }))
        .filter((x) => x.q && x.a)
        .slice(0, BLOCK_ITEMS_MAX),
    }),
    check: (_d, data) => (data.faq?.length ? null : 'Add at least one question with its answer.'),
    summary: (b) => count(b.data?.faq?.length ?? 0, 'question', 'questions'),
  },

  dropdown: {
    label: 'Dropdown',
    zone: 'body',
    // Opens downward, so it gets the whole row.
    grid: {},
    url: false,
    titleError: 'Give the button a title.',
    clicks: true,
    empty: () => ({ links: [{ title: '', url: '' }] }),
    // Links that aren't web links are dropped (they're redirect targets); a
    // missing title comes from the site's name.
    clean: (d) => ({
      links: (Array.isArray(d.links) ? d.links : [])
        .map((x) => ({ title: str(x?.title, 120), url: normalizeUrl(str(x?.url, 2000)) ?? '' }))
        .filter((x) => x.url)
        .map((x) => ({ title: x.title || detectLink(x.url)?.title || x.url, url: x.url }))
        .slice(0, BLOCK_ITEMS_MAX),
    }),
    check: (_d, data) => (data.links?.length ? null : 'Add at least one link to the dropdown.'),
    summary: (b) => count(b.data?.links?.length ?? 0, 'link', 'links'),
  },

  flip: {
    label: 'Flip card',
    zone: 'body',
    grid: { w: 1, h: 2 },
    url: false,
    titleError: null,
    clicks: false,
    empty: () => ({ front: 'image', back: 'text' }),
    clean: (d) => {
      const side = (v: unknown): FlipSide => (v === 'image' ? 'image' : 'text');
      return { front: side(d.front), back: side(d.back) };
    },
    check: (d, data) => {
      if (data.front === 'image' ? !d.media_id : !d.title.trim()) return 'Add the front of the card: a picture or some text.';
      if (data.back === 'image' ? !d.media2_id : !d.subtitle.trim()) return 'Add the back of the card: a picture or some text.';
      return null;
    },
    // A side showing a picture keeps no text, and the other way round.
    finish: (row, d, data) => ({
      ...row,
      title: data.front === 'image' ? '' : row.title,
      subtitle: data.back === 'image' ? '' : row.subtitle,
      media_id: data.front === 'image' ? d.media_id : null,
      media2_id: data.back === 'image' ? d.media2_id : null,
    }),
    summary: (b) => `${b.data?.front === 'image' ? 'Picture' : 'Text'} → ${b.data?.back === 'image' ? 'picture' : 'text'}`,
  },

  banner: {
    label: 'Banner',
    zone: 'body',
    // Wide by nature: the whole row.
    grid: {},
    url: 'optional',
    titleError: null,
    clicks: true,
    empty: () => ({ look: 'text' }),
    clean: (d) => {
      const out: LinkBlockData = { look: d.look === 'image' ? 'image' : 'text' };
      const cta = str(d.cta, BANNER_CTA_MAX);
      if (cta) out.cta = cta;
      const ends = typeof d.ends === 'string' ? Date.parse(d.ends) : NaN;
      if (Number.isFinite(ends) && ends > Date.UTC(2020, 0, 1) && ends < Date.now() + COUNTDOWN_MAX_MS) out.ends = new Date(ends).toISOString();
      if (BANNER_TAGS.some((t) => t.value === d.tag)) out.tag = d.tag as BannerTag;
      if (d.pin === 'top') out.pin = 'top';
      return out;
    },
    check: (d, data) =>
      data.look === 'image' ? (d.media_id ? null : 'Pick the banner’s picture.') : d.title.trim() ? null : 'Give the banner some words.',
    // A text banner keeps no picture.
    finish: (row, _d, data) => (data.look === 'image' ? row : { ...row, media_id: null }),
    summary: (b) => [b.data?.look === 'image' ? 'Picture' : 'Text', b.data?.ends ? 'countdown' : '', b.data?.pin === 'top' ? 'pinned to the top' : ''].filter(Boolean).join(' · '),
  },

  video: {
    label: 'Video clip',
    zone: 'body',
    // A tall tile in a bento grid; the whole row in a stack.
    grid: { w: 1, h: 2 },
    url: false,
    titleError: null,
    clicks: false,
    empty: () => ({ aspect: '16:9' }),
    clean: (d) => {
      const aspect = VIDEO_ASPECTS.find((a) => a.value === d.aspect)?.value ?? '16:9';
      return { aspect, ...(d.loop === true ? { loop: true as const } : {}) };
    },
    check: (d) => (d.media_id ? null : 'Pick a video from your media.'),
    summary: (b) => `${VIDEO_ASPECTS.find((a) => a.value === b.data?.aspect)?.label ?? 'Wide'}${b.data?.loop ? ' · silent loop' : ''}`,
  },

  image: {
    label: 'Photo',
    zone: 'body',
    // A photo is a tile; in a stack it takes the page's width.
    grid: { w: 1, h: 2 },
    url: 'optional',
    titleError: null,
    clicks: true,
    empty: none,
    clean: (d) => {
      const out: LinkBlockData = {};
      const w = Math.floor(Number(d.media_width));
      const h = Math.floor(Number(d.media_height));
      if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 && w <= 20000 && h <= 20000) {
        out.media_width = w;
        out.media_height = h;
      }
      return out;
    },
    check: (d) => (d.media_id ? null : 'Pick a photo from your device.'),
    summary: () => '',
  },

  collection: {
    label: 'Collection',
    zone: 'body',
    // A shelf of products: the whole row.
    grid: {},
    url: false,
    titleError: null,
    clicks: true,
    empty: () => ({ items: [{ title: '', price: '', url: '' }], shop: 'grid' }),
    // A product needs a name and a buy link that's a web link (they're redirect targets).
    clean: (d) => {
      const items = (Array.isArray(d.items) ? d.items : [])
        .map((x): ShopItem => {
          const it: ShopItem = { title: str(x?.title, 120), price: str(x?.price, 40), url: normalizeUrl(str(x?.url, 2000)) ?? '' };
          const was = str(x?.was, 40);
          if (was) it.was = was;
          if (typeof x?.media_id === 'string' && UUID.test(x.media_id)) it.media_id = x.media_id;
          if (x?.sold === true) it.sold = true;
          return it;
        })
        .filter((x) => x.title && x.url)
        .slice(0, BLOCK_ITEMS_MAX);
      const out: LinkBlockData = { items, shop: SHOP_LAYOUTS.find((l) => l.value === d.shop)?.value ?? 'grid' };
      const buy = str(d.buy, SHOP_CTA_MAX);
      if (buy) out.buy = buy;
      return out;
    },
    check: (_d, data) => (data.items?.length ? null : 'Add at least one item with its name and link.'),
    summary: (b) => `${count(b.data?.items?.length ?? 0, 'item', 'items')} · ${(SHOP_LAYOUTS.find((l) => l.value === b.data?.shop)?.label ?? 'Grid').toLowerCase()}`,
  },
};

/**
 * Where a click on a block goes: a dropdown's or a collection's item (by its
 * index), or the block's own link. Undefined when there's nowhere to go. The
 * click redirect (app/u/go) reads only live releases, so this is never an
 * open redirect.
 */
export function clickTarget(b: Pick<LinkBlock, 'kind' | 'url' | 'data'>, item?: number): string | undefined {
  if (b.kind === 'dropdown') return item !== undefined && Number.isInteger(item) ? b.data?.links?.[item]?.url : undefined;
  if (b.kind === 'collection') return item !== undefined && Number.isInteger(item) ? b.data?.items?.[item]?.url : undefined;
  return b.url ?? undefined;
}

/** A banner countdown's time left, as "2d 04h 10m 05s" (days only when there are some). */
export function countdownText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400);
  const two = (n: number) => String(n).padStart(2, '0');
  const hms = `${two(Math.floor((s % 86400) / 3600))}h ${two(Math.floor((s % 3600) / 60))}m ${two(s % 60)}s`;
  return d ? `${d}d ${hms}` : hms;
}

/** Keep only what a block kind uses, trimmed and capped; empty rows dropped. */
export function cleanBlockData(kind: LinkBlockKind, raw: unknown): LinkBlockData {
  const def = BLOCKS[kind];
  if (!def) return {};
  return def.clean((raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>);
}

/** The editor list's line under a block's title ('' when the kind has none). */
export function blockSummary(b: LinkBlock): string {
  return BLOCKS[b.kind]?.summary?.(b) ?? '';
}

/**
 * Which switch of a tabbed page a block belongs to: its own choice when set,
 * else products and priced collections go to Shop and everything else to
 * Links. A page without tabs shows one list and never calls this.
 */
export function blockTab(b: Pick<LinkBlock, 'kind' | 'layout' | 'data'>): PageTab {
  const own = b.layout?.tab;
  if (own === 'links' || own === 'shop') return own;
  if (b.kind === 'product') return 'shop';
  if (b.kind === 'collection' && (b.data?.items ?? []).some((it) => !!it.price?.trim())) return 'shop';
  return 'links';
}

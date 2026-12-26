import type { BlockLayout, PageTab } from './linkLayout';
import { BRAND_ICONS, type BlockStyle } from './linkBlockStyle';
import type { LinkBlock } from './linkPage';
import { cleanSell, formatPrice, type ProductSell } from './linkSelling';
import { detectLink, normalizeUrl } from './linkUrls';
import { cleanFields, cleanFormButton, cleanFormGate, emptyForm, FORM_SUBMIT_MAX, FORM_THANKS_MAX, type FormButtonShape, type FormField } from './linkForms';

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

export const BLOCK_KINDS = ['link', 'product', 'embed', 'header', 'social', 'faq', 'dropdown', 'flip', 'banner', 'video', 'collection', 'image', 'form', 'map', 'countdown'] as const;
export type LinkBlockKind = (typeof BLOCK_KINDS)[number];

export type FlipSide = 'text' | 'image';
/** Banner (phase 4, slice 2): a coloured strip with words, a picture with words over it, or several pictures visitors swipe through (p350). */
export type BannerLook = 'text' | 'image' | 'slides';
/** One picture of a sliding banner, with words over it and a link of its own. */
export interface BannerSlide {
  media_id: string;
  title?: string;
  url?: string;
}
export const BANNER_SLIDES_MAX = 10;
/** How long each slide shows when they change by themselves. */
export const BANNER_SLIDE_MS = 5000;
/** A sliding banner's slides ([] for every other block). */
export function bannerSlides(b: Pick<LinkBlock, 'kind' | 'data'>): BannerSlide[] {
  return b.kind === 'banner' && b.data?.look === 'slides' && Array.isArray(b.data.slides) ? b.data.slides : [];
}
/** What's wrong with a sliding banner's links as typed, or null (cleaning alone would drop a bad one without a word). */
export function slidesProblem(d: LinkBlockData | undefined): string | null {
  const bad = d?.look === 'slides' ? (d.slides ?? []).findIndex((x) => !!x?.url?.trim() && !normalizeUrl(x.url)) : -1;
  return bad >= 0 ? `Slide ${bad + 1}: add a link that starts with https://, or leave it empty.` : null;
}
/** How many times a sliding banner's words repeat in one loop, so short words fill the strip without a gap. */
export function slideRepeats(chars: number): number {
  return Math.min(8, Math.max(1, Math.ceil(60 / Math.max(1, chars))));
}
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

/**
 * Countdown (p209): how the timer looks. Every style draws with the page's
 * own cards, buttons, accent and fonts, so it follows the theme.
 */
export const COUNTDOWN_STYLES = [
  { value: 'cards', label: 'Tiles', hint: 'Each number on its own card' },
  { value: 'flip', label: 'Flip clock', hint: 'Split tiles like a flip clock' },
  { value: 'ring', label: 'Rings', hint: 'Numbers inside rings that empty' },
  { value: 'minimal', label: 'Big numbers', hint: 'Large numbers, no boxes' },
  { value: 'pill', label: 'Button', hint: 'One line in a button' },
  { value: 'bold', label: 'Spotlight', hint: 'A block in your accent colour' },
] as const;
export type CountdownStyle = (typeof COUNTDOWN_STYLES)[number]['value'];
export const COUNTDOWN_DONE_MAX = 120;

/**
 * Where on the page a countdown shows (data.spot). No spot = in the links,
 * in the list's order like any block. The others take it out of the links:
 *
 *   top     the very top, above everything (top banners too)
 *   banner  with the banners pinned above the name, in the list's order
 *   below   under the name, bio and icons, just above the links
 *   bottom  under the links, at the end of the page
 */
export const COUNTDOWN_SPOTS = [
  { value: 'top', label: 'Top of page', hint: 'Above everything, top banners too' },
  { value: 'banner', label: 'Top banner', hint: 'With the banners pinned above your name' },
  { value: 'below', label: 'Below the header', hint: 'Under your name and bio, above the links' },
  { value: 'links', label: 'In your links', hint: 'Among your links, in the list’s order' },
  { value: 'bottom', label: 'Bottom of page', hint: 'Under your links, at the end' },
] as const;
export type PageSpot = (typeof COUNTDOWN_SPOTS)[number]['value'];
export type CountdownSpot = Exclude<PageSpot, 'links'>;

/** Where a block shows on the page: a pinned banner in the top banners, a countdown where it was put, the rest in the links. */
export function blockSpot(b: Pick<LinkBlock, 'kind' | 'data'>): PageSpot {
  if (b.kind === 'banner') return b.data?.pin === 'top' ? 'banner' : 'links';
  if (b.kind === 'countdown') return COUNTDOWN_SPOTS.find((x) => x.value !== 'links' && x.value === b.data?.spot)?.value ?? 'links';
  return 'links';
}

/** Time left split into days, hours, minutes and seconds (all 0 once it's over). */
export function countdownParts(ms: number): { d: number; h: number; m: number; s: number } {
  const t = Math.max(0, Math.floor(ms / 1000));
  return { d: Math.floor(t / 86400), h: Math.floor((t % 86400) / 3600), m: Math.floor((t % 3600) / 60), s: t % 60 };
}

/** A countdown end, cleaned: a real time after 2020 and at most three years ahead, else undefined. */
export function cleanEnds(v: unknown): string | undefined {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) && t > Date.UTC(2020, 0, 1) && t < Date.now() + COUNTDOWN_MAX_MS ? new Date(t).toISOString() : undefined;
}

/** Map (p208): the shapes a map can take, and how close it starts. */
export const MAP_ASPECTS = [
  { value: '16:9', label: 'Wide', css: '16 / 9' },
  { value: '4:3', label: 'Classic', css: '4 / 3' },
  { value: '1:1', label: 'Square', css: '1 / 1' },
] as const;
export type MapAspect = (typeof MAP_ASPECTS)[number]['value'];
export const MAP_ZOOM_DEFAULT = 15;
export const MAP_PLACE_MAX = 300;

/**
 * Google Maps' keyless embed for a place (an address, a business name or
 * "lat,lng"): the same map Google shows when you share "Embed a map".
 */
export function mapEmbedSrc(place: string, zoom = MAP_ZOOM_DEFAULT, satellite = false): string {
  const z = Math.min(21, Math.max(1, Math.round(zoom)));
  return `https://www.google.com/maps?q=${encodeURIComponent(place)}&z=${z}&t=${satellite ? 'k' : 'm'}&output=embed`;
}

/** The map's Directions button (p234): its words, its own colour and how see-through it is. */
export const MAP_GO_MAX = 24;
export const MAP_GO_ALPHA_MIN = 20;
const GO_HEX = /^#[0-9a-f]{6}$/i;

/** Keeps only valid button settings: words up to MAP_GO_MAX, a #RRGGBB colour, opacity 20-95 (100 is the default, not stored). */
export function cleanMapGo(d: { goText?: unknown; goColor?: unknown; goAlpha?: unknown } | null | undefined): { goText?: string; goColor?: string; goAlpha?: number } {
  const out: { goText?: string; goColor?: string; goAlpha?: number } = {};
  const text = typeof d?.goText === 'string' ? d.goText.replace(/\s+/g, ' ').trim().slice(0, MAP_GO_MAX) : '';
  if (text) out.goText = text;
  if (typeof d?.goColor === 'string' && GO_HEX.test(d.goColor)) out.goColor = d.goColor.toUpperCase();
  const a = Math.round(Number(d?.goAlpha) / 5) * 5;
  if (Number.isFinite(a) && a >= MAP_GO_ALPHA_MIN && a < 100) out.goAlpha = a;
  return out;
}

/** Black or white, whichever reads better on a #RRGGBB colour. */
export function inkOn(hex: string): '#111111' | '#FFFFFF' {
  const ch = (i: number) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const l = 0.2126 * ch(1) + 0.7152 * ch(3) + 0.0722 * ch(5);
  return 1.05 / (l + 0.05) >= (l + 0.05) / 0.0556 ? '#FFFFFF' : '#111111';
}

/**
 * How the Directions button looks: `text` null = the default word, `color`
 * null = the page accent (with its own ink), `alpha` 20-100 (the fill only,
 * so the words stay crisp).
 */
export function mapGoLook(d: { goText?: unknown; goColor?: unknown; goAlpha?: unknown } | null | undefined): { text: string | null; color: string | null; ink: string | null; alpha: number } {
  const c = cleanMapGo(d);
  return { text: c.goText ?? null, color: c.goColor ?? null, ink: c.goColor ? inkOn(c.goColor) : null, alpha: c.goAlpha ?? 100 };
}

/** Directions to a place in Google Maps (the app on phones). */
export function mapDirectionsUrl(place: string): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(place)}`;
}

/** The place on Google Maps (the app on phones). */
export function mapPlaceUrl(place: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`;
}

/** A short Google Maps share link (maps.app.goo.gl/…, goo.gl/maps/…), which only the server can expand. */
export function isShortMapsLink(raw: string | null | undefined): boolean {
  const t = (raw ?? '').trim();
  if (!t) return false;
  try {
    const u = new URL(/^https?:/i.test(t) ? t : `https://${t}`);
    const host = u.hostname.toLowerCase();
    return (host === 'maps.app.goo.gl' && /^\/[A-Za-z0-9_-]{4,60}\/?$/.test(u.pathname)) || (host === 'goo.gl' && /^\/maps\/[A-Za-z0-9_-]{4,60}\/?$/.test(u.pathname));
  } catch {
    return false;
  }
}

/** Pull the place out of a pasted Google Maps link ("…/maps/place/Pavilion+KL/@3.14,101.71,17z"), or the text itself. */
export function placeFromInput(input: string): string {
  const t = input.trim();
  if (!/^https?:\/\//i.test(t)) return t;
  try {
    const u = new URL(t);
    if (!/(^|\.)google\.[a-z.]+$/i.test(u.hostname) && !/^maps\.app\.goo\.gl$/i.test(u.hostname)) return t;
    const q = u.searchParams.get('q') || u.searchParams.get('query') || u.searchParams.get('destination');
    if (q) return q;
    const place = /\/maps\/(?:place|search)\/([^/@]+)/.exec(u.pathname)?.[1];
    if (place) return decodeURIComponent(place.replace(/\+/g, ' '));
    const at = /@(-?\d+\.\d+),(-?\d+\.\d+)/.exec(u.pathname)?.slice(1, 3);
    if (at) return at.join(',');
  } catch {
    /* not a link after all */
  }
  return t;
}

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
  /** banner: its look, button words, countdown end (ISO time), and pinned above the header. */
  look?: BannerLook;
  cta?: string;
  ends?: string;
  pin?: 'top';
  /** banner, colour strip only: its words slide across in a loop. */
  slide?: true;
  /** banner, slides only: its pictures, and whether they change by themselves. */
  slides?: BannerSlide[];
  auto?: true;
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
  /** social: a chosen brand icon, overriding the one detected from the link. */
  icon?: string;
  /** social: the uploaded picture used when icon is 'custom'. */
  icon_media_id?: string;
  /** product: sold right on the page (Stripe checkout) instead of through a buy link (p200). */
  sell?: ProductSell;
  /** form: its questions, the button's words and the thank-you message (lib/linkForms, p208). */
  fields?: FormField[];
  submit?: string;
  thanks?: string;
  /** form: the send button's own fill, words colour and shape (formButtonLook); unset = the page accent and corners. */
  btnColor?: string;
  btnText?: string;
  btnShape?: FormButtonShape;
  /** form: the most responses it takes, and when it opens and closes (FormGate, p308). */
  limit?: number;
  opens?: string;
  closes?: string;
  /** countdown: its style, the message when it's over (or hide it then); `ends`, `cta` as for a banner. */
  timer?: CountdownStyle;
  done?: string;
  after?: 'hide';
  /** countdown: where on the page it shows (COUNTDOWN_SPOTS); none = in the links. */
  spot?: CountdownSpot;
  /** map: the place, how close it starts, satellite view, its shape, and whether to show a directions button. */
  place?: string;
  zoom?: number;
  sat?: true;
  shape?: MapAspect;
  directions?: true;
  /** map: the Directions button's words, colour and opacity (mapGoLook). */
  goText?: string;
  goColor?: string;
  goAlpha?: number;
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

/** A picture's size in pixels when both are sane (photos and form banners keep their shape). */
function mediaSize(d: LinkBlockData): Pick<LinkBlockData, 'media_width' | 'media_height'> {
  const w = Math.floor(Number(d.media_width));
  const h = Math.floor(Number(d.media_height));
  return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 && w <= 20000 && h <= 20000 ? { media_width: w, media_height: h } : {};
}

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
      const icon = str(d.icon, 30);
      const customId = icon === 'custom' && typeof d.icon_media_id === 'string' && UUID.test(d.icon_media_id) ? d.icon_media_id : '';
      return {
        ...(email ? { email } : {}),
        ...(customId
          ? { icon: 'custom', icon_media_id: customId }
          : icon && (BRAND_ICONS as readonly string[]).includes(icon)
            ? { icon }
            : {}),
      };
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
      const out: LinkBlockData = { look: d.look === 'image' || d.look === 'slides' ? d.look : 'text' };
      const cta = str(d.cta, BANNER_CTA_MAX);
      if (cta) out.cta = cta;
      if (out.look === 'slides') {
        // A slide is its picture; words and a web link are optional.
        out.slides = (Array.isArray(d.slides) ? d.slides : [])
          .filter((x) => typeof x?.media_id === 'string' && UUID.test(x.media_id))
          .slice(0, BANNER_SLIDES_MAX)
          .map((x): BannerSlide => {
            const title = str(x.title, 120);
            const url = normalizeUrl(str(x.url, 2000));
            return { media_id: x.media_id, ...(title ? { title } : {}), ...(url ? { url } : {}) };
          });
        if (d.auto === true) out.auto = true;
        if (d.pin === 'top') out.pin = 'top';
        return out;
      }
      const ends = cleanEnds(d.ends);
      if (ends) out.ends = ends;
      if (d.pin === 'top') out.pin = 'top';
      if (d.slide === true && out.look === 'text') out.slide = true;
      return out;
    },
    check: (d, data) =>
      data.look === 'slides'
        ? data.slides?.length ? null : 'Add at least one picture to slide.'
        : data.look === 'image' ? (d.media_id ? null : 'Pick the banner’s picture.') : d.title.trim() ? null : 'Give the banner some words.',
    // A text banner keeps no picture; slides hold their own pictures, words and links.
    finish: (row, _d, data) =>
      data.look === 'image' ? row : data.look === 'slides' ? { ...row, title: '', subtitle: '', url: null, media_id: null } : { ...row, media_id: null },
    summary: (b) => [b.data?.look === 'slides' ? count(b.data.slides?.length ?? 0, 'slide', 'slides') : b.data?.look === 'image' ? 'Picture' : b.data?.slide ? 'Sliding text' : 'Text', b.data?.ends ? 'countdown' : '', b.data?.pin === 'top' ? 'pinned to the top' : ''].filter(Boolean).join(' · '),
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
    clean: (d) => ({ ...mediaSize(d) }),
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

  form: {
    label: 'Form',
    zone: 'body',
    // Questions need the room: the whole row.
    grid: {},
    url: false,
    titleError: null,
    clicks: false,
    empty: emptyForm,
    clean: (d) => {
      const out: LinkBlockData = { fields: cleanFields(d.fields) };
      const submit = str(d.submit, FORM_SUBMIT_MAX);
      if (submit) out.submit = submit;
      const thanks = str(d.thanks, FORM_THANKS_MAX);
      if (thanks) out.thanks = thanks;
      Object.assign(out, cleanFormGate(d), cleanFormButton(d));
      // The banner's own shape, so it shows whole (not cropped).
      return { ...out, ...mediaSize(d) };
    },
    check: (_d, data) => (data.fields?.length ? null : 'Add at least one question.'),
    summary: (b) => count(b.data?.fields?.length ?? 0, 'question', 'questions'),
  },

  map: {
    label: 'Map',
    zone: 'body',
    grid: {},
    url: false,
    titleError: null,
    clicks: false,
    empty: () => ({ place: '', zoom: MAP_ZOOM_DEFAULT, shape: '16:9', directions: true }),
    clean: (d) => {
      const zoom = Math.round(Number(d.zoom));
      const out: LinkBlockData = {
        place: placeFromInput(str(d.place, 2000)).slice(0, MAP_PLACE_MAX),
        zoom: Number.isFinite(zoom) && zoom >= 1 && zoom <= 21 ? zoom : MAP_ZOOM_DEFAULT,
        shape: MAP_ASPECTS.find((a) => a.value === d.shape)?.value ?? '16:9',
      };
      if (d.sat === true) out.sat = true;
      if (d.directions === true) Object.assign(out, { directions: true }, cleanMapGo(d));
      return out;
    },
    check: (_d, data) =>
      !data.place ? 'Type an address or a place name.' : isShortMapsLink(data.place) ? 'That short link couldn’t be read. Type the address instead.' : null,
    summary: (b) => b.data?.place ?? '',
  },

  countdown: {
    label: 'Countdown',
    zone: 'body',
    grid: {},
    // An optional link: a button under the timer (tracked like any click).
    url: 'optional',
    titleError: null,
    clicks: true,
    // A week from now, on the hour, so a new one is ready to tweak.
    empty: () => ({ ends: new Date(Math.ceil((Date.now() + 7 * 864e5) / 36e5) * 36e5).toISOString(), timer: 'cards' }),
    clean: (d) => {
      const out: LinkBlockData = { timer: COUNTDOWN_STYLES.find((x) => x.value === d.timer)?.value ?? 'cards' };
      const ends = cleanEnds(d.ends);
      if (ends) out.ends = ends;
      const done = str(d.done, COUNTDOWN_DONE_MAX);
      if (done) out.done = done;
      if (d.after === 'hide') out.after = 'hide';
      const cta = str(d.cta, BANNER_CTA_MAX);
      if (cta) out.cta = cta;
      const spot = blockSpot({ kind: 'countdown', data: d });
      if (spot !== 'links') out.spot = spot;
      return out;
    },
    check: (_d, data) => (data.ends ? null : 'Pick when the countdown ends.'),
    summary: (b) => {
      const style = COUNTDOWN_STYLES.find((x) => x.value === b.data?.timer)?.label ?? 'Tiles';
      const t = b.data?.ends ? new Date(b.data.ends) : null;
      const spot = blockSpot(b);
      const where = spot === 'links' ? '' : ` · ${COUNTDOWN_SPOTS.find((x) => x.value === spot)?.label.toLowerCase()}`;
      return (t ? `${style} · ends ${t.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}` : style) + where;
    },
  },
};

/**
 * Where a click on a block goes: a dropdown's or a collection's item or a
 * banner's slide (by its index), or the block's own link. Undefined when there's nowhere to go. The
 * click redirect (app/u/go) reads only live releases, so this is never an
 * open redirect.
 */
export function clickTarget(b: Pick<LinkBlock, 'kind' | 'url' | 'data'>, item?: number): string | undefined {
  if (b.kind === 'dropdown') return item !== undefined && Number.isInteger(item) ? b.data?.links?.[item]?.url : undefined;
  if (b.kind === 'collection') return item !== undefined && Number.isInteger(item) ? b.data?.items?.[item]?.url : undefined;
  if (b.kind === 'banner' && b.data?.look === 'slides') return item !== undefined && Number.isInteger(item) ? bannerSlides(b)[item]?.url : undefined;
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

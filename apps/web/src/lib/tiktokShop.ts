/**
 * TikTok Shop, the parts the browser and the server share: product shape,
 * link title rules and the readers for TikTok's answers. No secrets here;
 * signing and tokens live in tiktokShopServer.ts.
 */

export interface ShopLogin {
  username: string;
  avatar: string;
  region: string;
  /** A shop's own TikTok account can also link the products it sells. */
  ownShop: boolean;
  /** TikTok lets this account put a product link on photo posts. */
  photos: boolean;
  /** The approval ran out: connect again. */
  expired: boolean;
}

export interface ShopStatus {
  enabled: boolean;
  canManage: boolean;
  login: ShopLogin | null;
}

export type ShopSource = 'showcase' | 'shop';
/** Why a product can't be linked now; null = it can. */
export type ShopProblem = 'sold_out' | 'hidden' | 'not_approved' | null;

export interface ShopProduct {
  id: string;
  title: string;
  image: string;
  shop: string;
  /** Lowest and highest price as TikTok sends them ("12.21"). */
  min: string;
  max: string;
  currency: string;
  problem: ShopProblem;
}

export interface ShopProductPage {
  products: ShopProduct[];
  next: string | null;
}

/** The product picked for a post, and the words on its yellow link. */
export interface ShopPick {
  channelId: string;
  product: ShopProduct;
  linkTitle: string;
}

/** TikTok takes link titles under 30 characters, letters, numbers and spaces only. */
export const LINK_TITLE_MAX = 29;
/** Photos TikTok takes behind one shop link. */
export const SHOP_PHOTOS = { min: 2, max: 35 };

/** Why this media can't carry a shop link, or null. `photosAllowed` null = not known. */
export function shopMediaProblem(kinds: string[], photosAllowed: boolean | null): 'photoOff' | 'photoCount' | null {
  if (!kinds.includes('image')) return null;
  if (photosAllowed === false) return 'photoOff';
  const ok = kinds.every((k) => k === 'image') && kinds.length >= SHOP_PHOTOS.min && kinds.length <= SHOP_PHOTOS.max;
  return ok ? null : 'photoCount';
}

const NOT_ALLOWED = /[^\p{L}\p{M}\p{N} ]+/gu;

export function linkTitleProblem(title: string): 'empty' | 'long' | 'chars' | null {
  const v = title.trim();
  if (!v) return 'empty';
  if (v.length > LINK_TITLE_MAX) return 'long';
  return v.replace(NOT_ALLOWED, '') === v ? null : 'chars';
}

/** A link title TikTok accepts, made from the product's name, cut between words. */
export function suggestLinkTitle(name: string): string {
  // An apostrophe sits inside a word (Women's); anything else splits words.
  const clean = name.replace(/['’]/g, '').replace(NOT_ALLOWED, ' ').replace(/\s+/g, ' ').trim();
  let out = '';
  for (const word of clean.split(' ')) {
    const next = out ? `${out} ${word}` : word;
    if (next.length > LINK_TITLE_MAX) break;
    out = next;
  }
  if (out) return out;
  // One long word, or a language without spaces: cut between whole characters.
  for (const ch of clean) {
    if ((out + ch).length > LINK_TITLE_MAX) break;
    out += ch;
  }
  return out.trim();
}

/** A TikTok photo post, by its address. */
export const isPhotoPost = (url: string | null | undefined): boolean => /tiktok\.com\/@[^/]+\/photo\//i.test(url ?? '');

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const httpsUrl = (v: unknown): string => (/^https:\/\//i.test(str(v)) ? str(v) : '');

/** GET /affiliate_creator/202405/showcases/products */
export function readShowcase(data: unknown): ShopProductPage {
  const d = obj(data);
  const products = list(d.products).flatMap((raw): ShopProduct[] => {
    const p = obj(raw);
    const id = str(p.id);
    if (!id) return [];
    const price = obj(p.price);
    // What a buyer pays: the platform's discount, else the seller's, else full price.
    const paid = [price.platform_discount_price, price.seller_discount_price, price.original_price]
      .map(obj)
      .find((x) => str(x.minimum_amount));
    const own = obj(list(obj(p.addition).customized_main_images)[0]);
    const main = obj(list(p.main_images)[0]);
    const st = obj(p.status);
    const problem: ShopProblem =
      str(st.review_status) !== 'APPROVED' || str(st.added_status) === 'REJECTED'
        ? 'not_approved'
        : str(st.inventory_status) === 'SOLD_OUT'
          ? 'sold_out'
          : st.is_hidden === true
            ? 'hidden'
            : null;
    return [{
      id,
      title: str(p.title),
      image: httpsUrl(own.url) || httpsUrl(main.url),
      shop: str(obj(p.shop).name),
      min: str(paid?.minimum_amount),
      max: str(paid?.maximum_amount) || str(paid?.minimum_amount),
      currency: str(paid?.currency),
      problem,
    }];
  });
  return { products, next: str(d.next_page_token) || null };
}

/** GET /affiliate_creator/202509/shop_products */
export function readShopProducts(data: unknown): ShopProductPage {
  const d = obj(data);
  const products = list(d.products).flatMap((raw): ShopProduct[] => {
    const p = obj(raw);
    const id = str(p.id);
    if (!id) return [];
    const price = obj(p.price);
    return [{
      id,
      title: str(p.title),
      image: httpsUrl(obj(list(p.images)[0]).url),
      shop: str(p.brand_name),
      min: str(price.amount),
      max: str(price.amount),
      currency: str(price.currency),
      problem: str(p.added_status) === 'REJECTED' ? 'not_approved' : null,
    }];
  });
  return { products, next: str(d.next_page_token) || null };
}

export interface ShopProfile {
  username: string;
  avatar: string;
  accountType: string;
  region: string;
  permissions: string[];
}

/** GET /affiliate_creator/202508/profiles */
export function readProfile(data: unknown): ShopProfile {
  const d = obj(data);
  return {
    username: str(d.username),
    avatar: httpsUrl(obj(d.avatar).url),
    accountType: str(d.user_type),
    region: str(d.selection_region) || str(d.register_region),
    permissions: list(d.permissions).map(str).filter(Boolean),
  };
}

/** "RM"-style price in the reader's language; "" when TikTok sent none. */
export function priceLabel(p: Pick<ShopProduct, 'min' | 'max' | 'currency'>, locale: string): string {
  if (!p.min) return '';
  const one = (v: string): string => {
    const n = Number(v);
    if (!Number.isFinite(n) || !p.currency) return [p.currency, v].filter(Boolean).join(' ');
    try {
      return new Intl.NumberFormat(locale, { style: 'currency', currency: p.currency }).format(n);
    } catch {
      return `${p.currency} ${v}`;
    }
  };
  return p.max && Number(p.max) !== Number(p.min) ? `${one(p.min)} - ${one(p.max)}` : one(p.min);
}

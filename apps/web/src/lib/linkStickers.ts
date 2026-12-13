/**
 * Stickers: decorations scattered over a link page (link_pages.appearance.stickers).
 *
 *   { e: '⚡', x: 12, y: 140, r: -12, s: 44 }
 *
 *   e  the sticker, one of the packs below (no free text: nothing to moderate)
 *   x  where its centre sits across the page, % of the page's width
 *   y  how far down, px from the top of the page (stickers decorate the header
 *      area mostly, and px keep them put while the links below change)
 *   r  tilt, degrees
 *   s  size, px
 *
 * Drawn as emoji, so they cost no image files and scale crisply. Pure: shared
 * by the editor, the public page and the tests.
 */

export interface Sticker {
  /** An emoji from the packs below. Exactly one of `e` or `g` is set. */
  e?: string;
  /** A GIPHY sticker URL (https, *.giphy.com, .gif or .webp). */
  g?: string;
  x: number;
  y: number;
  r: number;
  s: number;
}

export const STICKER_MAX = 12;
export const STICKER_RANGE = {
  x: { min: 0, max: 100 },
  y: { min: 0, max: 1600 },
  r: { min: -45, max: 45 },
  s: { min: 24, max: 120 },
} as const;

export const STICKER_PACKS: { id: string; label: string; blurb: string; items: string[] }[] = [
  { id: 'sosial', label: 'Sosial', blurb: 'Bolts, buzz and honey', items: ['⚡', '🐝', '🍯', '✨', '🌟', '💛', '🔥', '🚀'] },
  { id: 'sale', label: 'Sale day', blurb: 'For drops and promos', items: ['🏷️', '🛍️', '💸', '🎁', '📦', '💯', '🆕', '⏰'] },
  { id: 'cute', label: 'Soft', blurb: 'Hearts, blooms and bows', items: ['💖', '🌸', '🎀', '🧸', '🌈', '☁️', '🍓', '🦋'] },
  { id: 'creator', label: 'Creator', blurb: 'Make, film, post', items: ['🎬', '🎧', '📸', '🎨', '🎮', '🎤', '💻', '📚'] },
  { id: 'food', label: 'Food', blurb: 'Take a bite', items: ['🍜', '🍕', '🧋', '🍩', '🌶️', '🍳', '🥐', '☕'] },
  { id: 'party', label: 'Party', blurb: 'Celebrate something', items: ['🎉', '🥳', '🎈', '🪩', '🍾', '🎊', '👑', '💎'] },
];

const ALL = new Set(STICKER_PACKS.flatMap((p) => p.items));
export const isSticker = (e: unknown): e is string => typeof e === 'string' && ALL.has(e);

/** A GIPHY sticker URL: https, a giphy.com host, a .gif or .webp path. */
export function isGifSticker(url: unknown): url is string {
  if (typeof url !== 'string' || url.length > 500) return false;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    if (host !== 'giphy.com' && !host.endsWith('.giphy.com')) return false;
    return /\.(gif|webp)$/i.test(u.pathname);
  } catch {
    return false;
  }
}

/** The image source for a GIF sticker, or null for an emoji one. */
export const stickerGif = (s: Sticker): string | null => (isGifSticker(s.g) ? s.g : null);

const clampNum = (v: unknown, min: number, max: number): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.min(max, Math.max(min, v))) : null;

/** Keep only well-formed stickers from the packs or GIPHY, in range, at most STICKER_MAX. */
export function cleanStickers(raw: unknown): Sticker[] {
  if (!Array.isArray(raw)) return [];
  const out: Sticker[] = [];
  for (const it of raw) {
    if (out.length >= STICKER_MAX) break;
    if (!it || typeof it !== 'object') continue;
    const r = it as Record<string, unknown>;
    const emoji = isSticker(r.e) ? r.e : null;
    const gif = isGifSticker(r.g) ? r.g : null;
    if (!emoji && !gif) continue;
    const x = clampNum(r.x, STICKER_RANGE.x.min, STICKER_RANGE.x.max);
    const y = clampNum(r.y, STICKER_RANGE.y.min, STICKER_RANGE.y.max);
    const rot = clampNum(r.r, STICKER_RANGE.r.min, STICKER_RANGE.r.max);
    const s = clampNum(r.s, STICKER_RANGE.s.min, STICKER_RANGE.s.max);
    if (x === null || y === null || rot === null || s === null) continue;
    out.push({ ...(emoji ? { e: emoji } : {}), ...(gif ? { g: gif } : {}), x, y, r: rot, s });
  }
  return out;
}

/**
 * Somewhere new for a sticker: around the header, along the left or right
 * edge (so it decorates rather than covers the name), tilted a little.
 * `rand` is injectable for tests.
 */
export function placeSticker(item: string | Pick<Sticker, 'e' | 'g'>, existing: Sticker[], rand: () => number = Math.random): Sticker {
  const base = typeof item === 'string' ? { e: item } : { ...(item.e ? { e: item.e } : {}), ...(item.g ? { g: item.g } : {}) };
  const left = existing.filter((s) => s.x < 50).length <= existing.filter((s) => s.x >= 50).length;
  const x = left ? 6 + rand() * 18 : 76 + rand() * 18;
  const y = 24 + rand() * 190;
  return { ...base, x: Math.round(x), y: Math.round(y), r: Math.round(rand() * 40 - 20), s: Math.round(40 + rand() * 24) };
}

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
  e: string;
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

const clampNum = (v: unknown, min: number, max: number): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.min(max, Math.max(min, v))) : null;

/** Keep only well-formed stickers from the packs, in range, at most STICKER_MAX. */
export function cleanStickers(raw: unknown): Sticker[] {
  if (!Array.isArray(raw)) return [];
  const out: Sticker[] = [];
  for (const it of raw) {
    if (out.length >= STICKER_MAX) break;
    if (!it || typeof it !== 'object') continue;
    const r = it as Record<string, unknown>;
    if (!isSticker(r.e)) continue;
    const x = clampNum(r.x, STICKER_RANGE.x.min, STICKER_RANGE.x.max);
    const y = clampNum(r.y, STICKER_RANGE.y.min, STICKER_RANGE.y.max);
    const rot = clampNum(r.r, STICKER_RANGE.r.min, STICKER_RANGE.r.max);
    const s = clampNum(r.s, STICKER_RANGE.s.min, STICKER_RANGE.s.max);
    if (x === null || y === null || rot === null || s === null) continue;
    out.push({ e: r.e, x, y, r: rot, s });
  }
  return out;
}

/**
 * Somewhere new for a sticker: around the header, along the left or right
 * edge (so it decorates rather than covers the name), tilted a little.
 * `rand` is injectable for tests.
 */
export function placeSticker(e: string, existing: Sticker[], rand: () => number = Math.random): Sticker {
  const left = existing.filter((s) => s.x < 50).length <= existing.filter((s) => s.x >= 50).length;
  const x = left ? 6 + rand() * 18 : 76 + rand() * 18;
  const y = 24 + rand() * 190;
  return { e, x: Math.round(x), y: Math.round(y), r: Math.round(rand() * 40 - 20), s: Math.round(40 + rand() * 24) };
}

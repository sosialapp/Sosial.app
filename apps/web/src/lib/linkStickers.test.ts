import { describe, expect, it } from 'vitest';
import { cleanStickers, isGifSticker, isSticker, placeSticker, STICKER_MAX, STICKER_PACKS } from './linkStickers';
import { bgCss, cleanAppearance, resolveLook } from './linkPage';
import { CATALOG, catalogFor, looksLikeUrl, QUICK_TILES } from './linkCatalog';
import { BLOCK_KINDS, blockSummary, cleanBlockData } from './linkBlocks';
import { cleanProfile, hasProfile } from './linkProfile';

describe('stickers', () => {
  it('keeps only pack stickers, in range, capped', () => {
    const many = Array.from({ length: 20 }, () => ({ e: '⚡', x: 10, y: 10, r: 0, s: 40 }));
    expect(cleanStickers(many)).toHaveLength(STICKER_MAX);
    expect(cleanStickers([{ e: '<script>', x: 1, y: 1, r: 0, s: 40 }])).toEqual([]);
    expect(cleanStickers([{ e: '🐝', x: 500, y: -9, r: 90, s: 1 }])).toEqual([{ e: '🐝', x: 100, y: 0, r: 45, s: 24 }]);
    expect(cleanStickers([{ e: '🐝', x: 'a', y: 1, r: 0, s: 40 }])).toEqual([]);
    expect(cleanStickers('nope')).toEqual([]);
  });

  it('every pack item is a sticker', () => {
    for (const p of STICKER_PACKS) for (const e of p.items) expect(isSticker(e)).toBe(true);
  });

  it('accepts GIPHY stickers, refuses lookalike URLs', () => {
    const gif = 'https://media.giphy.com/media/abc123/giphy.gif';
    const webp = 'https://media3.giphy.com/media/xyz789/giphy.webp';
    expect(isGifSticker(gif)).toBe(true);
    expect(isGifSticker(webp)).toBe(true);
    expect(isGifSticker('http://media.giphy.com/media/a/giphy.gif')).toBe(false);
    expect(isGifSticker('https://evil.example/giphy.gif')).toBe(false);
    expect(isGifSticker('https://giphy.com.evil.example/a.gif')).toBe(false);
    expect(cleanStickers([{ g: gif, x: 10, y: 20, r: 0, s: 48 }])).toEqual([{ g: gif, x: 10, y: 20, r: 0, s: 48 }]);
    expect(cleanStickers([{ g: 'https://evil.example/a.gif', x: 10, y: 20, r: 0, s: 48 }])).toEqual([]);
    expect(placeSticker({ g: gif }, [], () => 0.5).g).toBe(gif);
  });

  it('places new stickers on the emptier edge, inside the ranges', () => {
    const first = placeSticker('⚡', [], () => 0.5);
    expect(first.x).toBeLessThan(50);
    const second = placeSticker('🐝', [first], () => 0.5);
    expect(second.x).toBeGreaterThan(50);
    expect(cleanStickers([first, second])).toEqual([first, second]);
  });

  it('survives cleanAppearance and reaches the resolved look', () => {
    const a = cleanAppearance({ stickers: [{ e: '🍯', x: 20, y: 120, r: -10, s: 50 }] });
    expect(a.stickers).toHaveLength(1);
    expect(resolveLook('light', a).stickers[0].e).toBe('🍯');
    expect(cleanAppearance({ stickers: [] }).stickers).toBeUndefined();
  });
});

describe('title font and colour', () => {
  it('sets variables only when they differ from the page', () => {
    const plain = resolveLook('light', {});
    expect(plain.vars['--lp-title-font']).toBeUndefined();
    expect(plain.vars['--lp-title']).toBeUndefined();
    expect(plain.titleFontHref).toBeNull();

    const own = resolveLook('light', { title: { font: 'Syne', color: '#FF0000' } });
    expect(own.vars['--lp-title-font']).toContain('Syne');
    expect(own.vars['--lp-title']).toBe('#FF0000');
    expect(own.titleFontHref).toContain('Syne');
  });

  it('cleans unknown fonts and bad colours away', () => {
    expect(cleanAppearance({ title: { font: 'Comic Sans', color: 'red' } }).title).toBeUndefined();
    expect(cleanAppearance({ title: { font: 'Fraunces' } }).title).toEqual({ font: 'Fraunces' });
  });
});

describe('social icon position', () => {
  it('is kept, and does not switch on the profile header', () => {
    expect(cleanProfile({ socials: 'bottom' })).toEqual({ socials: 'bottom' });
    expect(cleanProfile({ socials: 'top' })).toEqual({});
    expect(hasProfile({ socials: 'bottom' })).toBe(false);
  });
});

describe('add catalogue', () => {
  it('only offers real block kinds, with unique ids', () => {
    const ids = new Set<string>();
    for (const c of CATALOG) {
      expect(BLOCK_KINDS).toContain(c.kind);
      expect(ids.has(c.id)).toBe(false);
      ids.add(c.id);
    }
    for (const t of QUICK_TILES) expect(ids.has(t)).toBe(true);
  });

  it('every block kind can be added from somewhere', () => {
    for (const k of BLOCK_KINDS) expect(CATALOG.some((c) => c.kind === k)).toBe(true);
  });

  it('filters by category and searches names and descriptions', () => {
    expect(catalogFor('social').every((c) => c.cats.includes('social'))).toBe(true);
    expect(catalogFor('all')).toHaveLength(CATALOG.length);
    expect(catalogFor('suggested', 'tiktok').map((c) => c.id)).toEqual(expect.arrayContaining(['tiktok', 'tt-video']));
    expect(catalogFor('basics', 'questions').map((c) => c.id)).toContain('faq');
  });

  it('tells a pasted address from a search', () => {
    expect(looksLikeUrl('https://shop.example.com')).toBe(true);
    expect(looksLikeUrl('shop.example.com/sale')).toBe(true);
    expect(looksLikeUrl('product collection')).toBe(false);
    expect(looksLikeUrl('faq')).toBe(false);
  });
});

describe('sand wallpaper', () => {
  it('moves by default, can be stilled, and survives cleaning', () => {
    expect(resolveLook('light', { bg: { kind: 'sand', color: '#E8C07A', color2: '#C2652A' } }).bgMotion).toBe(true);
    expect(resolveLook('light', { bg: { kind: 'sand', color: '#E8C07A', color2: '#C2652A', motion: false } }).bgMotion).toBe(false);
    expect(cleanAppearance({ bg: { kind: 'sand', color: '#E8C07A', color2: '#C2652A' } }).bg).toEqual({ kind: 'sand', color: '#E8C07A', color2: '#C2652A' });
  });
  it('has a grainy, layered still frame in both colours', () => {
    const still = bgCss('sand', '#E8C07A', '#C2652A');
    expect(still).toContain('feTurbulence');
    expect(still).toContain('#E8C07A');
    expect(still).toContain('#C2652A');
  });
});

describe('collection layouts', () => {
  const items = [{ title: 'Menu', price: '', url: 'https://kuih.example/menu' }];
  it('keeps list, grid, carousel and showcase; anything else is a grid', () => {
    for (const shop of ['list', 'grid', 'row', 'showcase']) expect(cleanBlockData('collection', { items, shop }).shop).toBe(shop);
    expect(cleanBlockData('collection', { items, shop: 'masonry' }).shop).toBe('grid');
  });
  it('names its layout in the list under its title', () => {
    const b = { id: 'x', page_id: 'p', position: 0, kind: 'collection' as const, title: '', subtitle: '', url: null, price: '', media_id: null, media2_id: null, visible: true, data: { items, shop: 'showcase' as const } };
    expect(blockSummary(b)).toBe('1 item · showcase');
    expect(blockSummary({ ...b, data: { items, shop: 'row' as const } })).toBe('1 item · carousel');
  });
});

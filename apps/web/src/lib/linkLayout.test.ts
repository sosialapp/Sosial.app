import { describe, expect, it } from 'vitest';
import { cellSize, cleanBlockLayout, cleanPageLayout, resolveLayout, resolveShopLayout, ROW } from './linkLayout';

describe('link page layout', () => {
  it('defaults to the single column pages have always had', () => {
    expect(resolveLayout(undefined)).toEqual({ mode: 'stack', cols: 2, colsSm: 2, row: ROW.def, tabs: false });
    expect(resolveLayout({ mode: 'grid' })).toEqual({ mode: 'grid', cols: 2, colsSm: 2, row: ROW.def, tabs: false });
    expect(resolveLayout({ mode: 'grid', tabs: true }).tabs).toBe(true);
  });

  it('keeps only known page layout values, rows on the step', () => {
    expect(cleanPageLayout({ mode: 'masonry', cols: 5, colsSm: 9, row: 999, junk: 1 })).toEqual({ row: ROW.max });
    expect(cleanPageLayout({ mode: 'grid', cols: 3, colsSm: 4, row: 89, tabs: true })).toEqual({ mode: 'grid', cols: 3, colsSm: 4, row: 88, tabs: true });
    expect(cleanPageLayout({ tabs: 'yes' })).toEqual({});
    expect(cleanPageLayout('grid')).toEqual({});
    // Shop's own layout is cleaned the same way, and dropped when empty.
    expect(cleanPageLayout({ mode: 'grid', tabs: true, shop: { mode: 'stack', cols: 9, row: 60, tabs: true } })).toEqual({ mode: 'grid', tabs: true, shop: { mode: 'stack', row: 60 } });
    expect(cleanPageLayout({ tabs: true, shop: { junk: 1 } })).toEqual({ tabs: true });
  });

  it('keeps only known block sizes', () => {
    expect(cleanBlockLayout({ w: 'full', h: 2, sm: 2, tab: 'shop' })).toEqual({ w: 'full', sm: 2, h: 2, tab: 'shop' });
    expect(cleanBlockLayout({ w: 5, h: 0, sm: 9, x: 1 })).toEqual({});
    expect(cleanBlockLayout({ tab: 'both' })).toEqual({});
    expect(cleanBlockLayout({ w: '2' })).toEqual({});
  });

  it('places a block: its own size, else its kind’s, never wider than the grid', () => {
    expect(cellSize({}, {}, 3)).toEqual({ w: 'full', sm: 'full', h: '1' });
    expect(cellSize({}, { w: 1, h: 2 }, 3)).toEqual({ w: '1', sm: '1', h: '2' });
    expect(cellSize({ w: 2 }, { w: 1, h: 2 }, 3)).toEqual({ w: '2', sm: 'full', h: '2' });
    // Wider than the grid, or as wide: the whole row.
    expect(cellSize({ w: 3 }, {}, 2).w).toBe('full');
    expect(cellSize({ w: 4 }, {}, 4).w).toBe('full');
    expect(cellSize({ w: 3 }, {}, 4).w).toBe('3');
    // A bad stored size falls back to the kind's.
    expect(cellSize({ w: 9 } as never, { w: 1 }, 2).w).toBe('1');
  });

  it('resolves Shop from its own layout, falling back to Links where unset', () => {
    const page = { mode: 'grid' as const, cols: 3 as const, colsSm: 2 as const, row: 88, tabs: true, shop: { mode: 'stack' as const } };
    expect(resolveShopLayout(page)).toEqual({ mode: 'stack', cols: 3, colsSm: 2, row: 88, tabs: true });
    const own = { mode: 'grid' as const, cols: 2 as const, colsSm: 1 as const, row: 72, tabs: true, shop: { mode: 'grid' as const, cols: 4 as const, colsSm: 3 as const, row: 120 } };
    expect(resolveShopLayout(own)).toEqual({ mode: 'grid', cols: 4, colsSm: 3, row: 120, tabs: true });
    // Without Shop mode (or a Shop layout) it is exactly the Links layout.
    expect(resolveShopLayout({ mode: 'stack', cols: 2, row: ROW.def })).toEqual({ mode: 'stack', cols: 2, colsSm: 2, row: ROW.def, tabs: false });
  });

  it('gives a phone its own columns and lets a block choose its phone width', () => {
    // Three phone columns: a small tile stays a tile, a wider block takes the row.
    expect(cellSize({}, { w: 1 }, 4, 3)).toEqual({ w: '1', sm: '1', h: '1' });
    expect(cellSize({}, { w: 2 }, 4, 3).sm).toBe('full');
    // Its own phone width wins, and is clamped to the phone's columns.
    expect(cellSize({ w: 2, sm: 1 }, {}, 4, 3).sm).toBe('1');
    expect(cellSize({ sm: 2 }, {}, 4, 3).sm).toBe('2');
    expect(cellSize({ sm: 3 }, {}, 4, 2).sm).toBe('full');
    expect(cellSize({ sm: 'full' }, {}, 4, 4).sm).toBe('full');
    // One phone column: everything takes the row.
    expect(cellSize({}, { w: 1 }, 4, 1).sm).toBe('full');
  });
});

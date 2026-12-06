import { describe, expect, it } from 'vitest';
import { blockMotion, cleanBlockMotion, cleanPageMotion, hasMotion, INTENSITY, interactionsOf, motionVars } from './linkMotion';
import { cleanBlock } from './linkPageClient';
import { cleanAppearance } from './linkPage';

describe('motion presets', () => {
  it('keeps only known page motion, and drops the default intensity', () => {
    expect(cleanPageMotion({ enter: 'rise', stagger: true, hover: 'glow', ease: 'spring', intensity: 1.6, junk: 1 }))
      .toEqual({ enter: 'rise', stagger: true, hover: 'glow', ease: 'spring', intensity: 1.5 });
    expect(cleanPageMotion({ enter: 'spin', hover: 'explode', ease: 'linear', stagger: 'yes', intensity: INTENSITY.def })).toEqual({});
    expect(cleanPageMotion({ hover: 'none' })).toEqual({ hover: 'none' });
    expect(cleanPageMotion({ intensity: 99 }).intensity).toBe(INTENSITY.max);
  });

  it('lets a block follow the page, switch off, or choose its own', () => {
    const page = { enter: 'rise' as const, hover: 'scale' as const };
    expect(blockMotion(page, {})).toEqual({ enter: 'rise', hover: 'scale' });
    expect(blockMotion(page, { enter: 'none', hover: 'none' })).toEqual({ enter: null, hover: 'none' });
    expect(blockMotion(page, { enter: 'pop', hover: 'shine' })).toEqual({ enter: 'pop', hover: 'shine' });
    // No motion anywhere: no entrance, and the default lift (no attribute).
    expect(blockMotion({}, {})).toEqual({ enter: null, hover: null });
    expect(cleanBlockMotion({ enter: 'page', hover: 'wobble' })).toEqual({});
  });

  it('sets the ease and intensity variables, and knows when a page has motion', () => {
    expect(motionVars({ ease: 'spring', intensity: 2 })).toEqual({ '--lp-ease': 'cubic-bezier(0.34, 1.56, 0.64, 1)', '--lp-int': '2' });
    expect(motionVars({})).toEqual({ '--lp-ease': 'cubic-bezier(0.2, 0.8, 0.2, 1)', '--lp-int': '1' });
    expect(hasMotion({})).toBe(false);
    expect(hasMotion({ hover: 'none' })).toBe(true);
  });

  it('saves page motion in the appearance and block motion on every kind', () => {
    expect(cleanAppearance({ motion: { enter: 'fade', ease: 'bouncy' as never } })).toEqual({ motion: { enter: 'fade' } });
    expect(cleanAppearance({ motion: {} })).toEqual({});
    // A product has no icon or look of its own, but it can move.
    const product = cleanBlock({ kind: 'product', title: 'Shirt', url: 'shop.example', style: { enter: 'pop', hover: 'tilt', icon: { kind: 'lucide', name: 'Heart' } } });
    expect('row' in product && product.row.style).toEqual({ enter: 'pop', hover: 'tilt' });
    const link = cleanBlock({ kind: 'link', title: 'Shop', url: 'shop.example', style: { enter: 'none', align: 'left' } });
    expect('row' in link && link.row.style).toEqual({ enter: 'none', align: 'left' });
  });

  it('keeps the scroll and pointer switches, and only reveals when there is an entrance', () => {
    expect(cleanPageMotion({ enter: 'rise', reveal: true, parallax: true, magnetic: true, spotlight: true }))
      .toEqual({ enter: 'rise', reveal: true, parallax: true, magnetic: true, spotlight: true });
    // Nothing to reveal without an entrance.
    expect(cleanPageMotion({ reveal: true, magnetic: true })).toEqual({ magnetic: true });
    expect(cleanPageMotion({ parallax: 'yes', spotlight: 1 })).toEqual({});
    expect(interactionsOf({ enter: 'fade', reveal: true, spotlight: true })).toEqual(['reveal', 'spotlight']);
    // No switches: no script on the page.
    expect(interactionsOf({ enter: 'fade', hover: 'glow' })).toEqual([]);
  });
});

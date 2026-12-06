import { describe, expect, it } from 'vitest';
import { cleanBgDesktop, cleanBgFx, overlayCss } from './linkBackground';
import { cleanAppearance, resolveLook } from './linkPage';

const PIC = '66666666-6666-4666-8666-666666666666';

describe('background extras', () => {
  it('keeps a valid overlay, on the step, and drops a blank or broken one', () => {
    expect(cleanBgFx({ overlay: { color: '#000000', opacity: 0.42, fade: true }, blur: 7.6 })).toEqual({ overlay: { color: '#000000', opacity: 0.4, fade: true }, blur: 8 });
    expect(cleanBgFx({ overlay: { color: '#000000', opacity: 0 } })).toEqual({});
    expect(cleanBgFx({ overlay: { color: 'black', opacity: 0.5 }, blur: 0 })).toEqual({});
    expect(cleanBgFx({ overlay: { color: '#FFFFFF', opacity: 5 } }).overlay?.opacity).toBe(0.9);
    expect(cleanBgFx({ blur: 99 }).blur).toBe(30);
  });

  it('draws the overlay as an even wash or a fade from the top', () => {
    expect(overlayCss({ color: '#000000', opacity: 0.5 })).toBe('#00000080');
    expect(overlayCss({ color: '#112233', opacity: 0.4, fade: true })).toBe('linear-gradient(180deg, #11223366 0%, #11223300 70%)');
  });

  it('keeps a desktop background of the static kinds only', () => {
    expect(cleanBgDesktop({ kind: 'gradient', color: '#111111', color2: '#FFFFFF' })).toEqual({ kind: 'gradient', color: '#111111', color2: '#FFFFFF' });
    expect(cleanBgDesktop({ kind: 'image', color: '#111111', media_id: PIC, color2: '#FFFFFF' })).toEqual({ kind: 'image', color: '#111111', media_id: PIC });
    // A picture without one isn't a background; video and motion are the phone's.
    expect(cleanBgDesktop({ kind: 'image', color: '#111111' })).toBeUndefined();
    expect(cleanBgDesktop({ kind: 'video', color: '#111111', media_id: PIC })).toBeUndefined();
    expect(cleanBgDesktop({ kind: 'aurora', color: '#111111' })).toBeUndefined();
  });

  it('resolves into the look, and blur only for pictures and videos', () => {
    const look = resolveLook('dark', { bg: { kind: 'image', color: '#000000', media_id: PIC }, bgFx: { overlay: { color: '#000000', opacity: 0.5 }, blur: 6 }, bgDesktop: { kind: 'flat', color: '#222222' } });
    expect(look.bgOverlay).toBe('#00000080');
    expect(look.bgBlur).toBe(6);
    expect(look.bgDesktop).toEqual({ kind: 'flat', color: '#222222' });
    expect(resolveLook('dark', { bg: { kind: 'flat', color: '#000000' }, bgFx: { blur: 6 } }).bgBlur).toBe(0);
    // Nothing set: nothing added.
    const plain = resolveLook('dark', {});
    expect([plain.bgOverlay, plain.bgBlur, plain.bgDesktop]).toEqual([null, 0, null]);
  });

  it('saves only what’s valid, and keeps the overlay when the background type changes', () => {
    const a = cleanAppearance({ bg: { kind: 'flat', color: '#FFFFFF' }, bgFx: { overlay: { color: '#000000', opacity: 0.3 } }, bgDesktop: { kind: 'video' as never, color: '#000000' } });
    expect(a).toEqual({ bg: { kind: 'flat', color: '#FFFFFF' }, bgFx: { overlay: { color: '#000000', opacity: 0.3 } } });
    // bgFx lives beside bg, so switching to a gradient keeps it.
    expect(cleanAppearance({ ...a, bg: { kind: 'gradient', color: '#FFFFFF', color2: '#000000' } }).bgFx).toEqual(a.bgFx);
  });
});

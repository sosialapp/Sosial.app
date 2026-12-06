import { describe, expect, it } from 'vitest';
import { cleanTune, cssVars, materialStyle, PILL, TUNE, type Surface } from './linkDesign';
import { cleanAppearance, resolveLook, THEMES } from './linkPage';

const surface = (material: Surface['material']): Surface => ({ material, color: '#123456', text: '#FEDCBA', radius: 14 });

describe('design engine', () => {
  it('draws each material exactly as pages looked before tokens', () => {
    expect(materialStyle(surface('fill'), {})).toEqual({ bg: '#123456', fg: '#FEDCBA', border: '0', shadow: 'none', backdrop: 'none' });
    expect(materialStyle(surface('outline'), {})).toEqual({ bg: 'transparent', fg: '#FEDCBA', border: '2px solid #123456', shadow: 'none', backdrop: 'none' });
    expect(materialStyle(surface('hard'), {}).shadow).toBe('4px 4px 0 #FEDCBA');
    expect(materialStyle(surface('soft'), {}).shadow).toBe('0 6px 18px -8px rgba(0,0,0,0.35)');
    expect(materialStyle(surface('glass'), {})).toEqual({
      bg: '#12345638', fg: '#FEDCBA', border: '1px solid #12345659', shadow: '0 8px 24px -14px rgba(0,0,0,0.45)', backdrop: 'blur(16px) saturate(1.5)',
    });
  });

  it('moves shadows with the light and scales them with strength', () => {
    // Light from the left: the hard shadow falls to the right only.
    expect(materialStyle(surface('hard'), { angle: 0 }).shadow).toBe('6px 0 0 #FEDCBA');
    expect(materialStyle(surface('soft'), { angle: 270 }).shadow).toBe('0 -6px 18px -8px rgba(0,0,0,0.35)');
    expect(materialStyle(surface('soft'), { shadow: 2 }).shadow).toBe('0 12px 36px -8px rgba(0,0,0,0.52)');
    expect(materialStyle(surface('hard'), { shadow: 0 }).shadow).toBe('none');
    expect(materialStyle(surface('glass'), { shadow: 0, blur: 0 })).toMatchObject({ shadow: 'none', backdrop: 'none' });
    expect(materialStyle(surface('fill'), { border: 3 }).border).toBe('3px solid #FEDCBA');
    expect(materialStyle(surface('outline'), { border: 0 }).border).toBe('0');
  });

  it('keeps fine-tune values in range and on the step', () => {
    expect(cleanTune({ size: 999, tracking: -1, leading: 1.234, angle: 400, align: 'justify', weight: 'bold', junk: 1 })).toEqual({
      size: 130, tracking: -0.05, leading: 1.25, angle: 359,
    });
    expect(cleanTune({ size: 112 })).toEqual({ size: 110 });
    expect(cleanTune({ align: 'left', speed: Number.NaN })).toEqual({ align: 'left' });
    expect(cleanTune(null)).toEqual({});
    for (const r of Object.values(TUNE)) expect(r.def).toBeGreaterThanOrEqual(r.min);
  });

  it('lets a fill go see-through without fading the words', () => {
    const button = resolveLook('light', { tune: { btnTransparency: 50 } }).tokens.button;
    expect(button.bg).toContain('color-mix');
    expect(button.bg).toContain('50%');
    // 0 = the material's own fill, 100 = none at all.
    expect(resolveLook('light', {}).tokens.button.bg).not.toContain('transparent');
    expect(resolveLook('light', { tune: { btnTransparency: 100 } }).tokens.button.bg).toBe('transparent');
    // Cards have their own control.
    expect(resolveLook('light', { tune: { cardTransparency: 100 } }).tokens.card.bg).toBe('transparent');
  });

  it('keeps outline text readable on the page, not on the card fill', () => {
    // Bolt: a dark card would normally give cream button text, but an outline
    // button has no fill, so the page's dark text is what reads on yellow.
    const bolt = resolveLook('bolt', { button: { style: 'outline' }, card: { style: 'outline' } });
    expect(bolt.btnFg).toBe(THEMES.bolt.fg);
    expect(bolt.tokens.card.fg).toBe(THEMES.bolt.fg);
    // A dark page with light text keeps the light outline text.
    const dark = resolveLook('light', { bg: { kind: 'flat', color: '#112233' }, text: '#ABCDEF', button: { style: 'outline' } });
    expect(dark.btnFg).toBe('#ABCDEF');
  });

  it('prints hard shadows in the ink the user picked', () => {
    const hard = resolveLook('light', { button: { style: 'hard' }, tune: { shadowColor: '#FF0000' } }).tokens.button;
    expect(hard.shadow).toMatch(/#FF0000$/);
    expect(hard.shadowInk).toBe('#FF0000');
    // Risograph defaults to a printed pink ink, shown in the editor as a hex.
    const riso = resolveLook('light', { button: { style: 'riso' } }).tokens.button;
    expect(riso.shadowInk).toMatch(/^#[0-9A-F]{6}$/i);
    expect(riso.shadow?.endsWith(riso.shadowInk!)).toBe(true);
    // A flat fill has no offset ink, so the editor hides the control.
    expect(resolveLook('light', { button: { style: 'fill' } }).tokens.button.shadowInk).toBeUndefined();
    // Only real hex colours are kept.
    expect(cleanTune({ shadowColor: 'red' })).toEqual({});
    expect(cleanTune({ shadowColor: '#00FF00' })).toEqual({ shadowColor: '#00FF00' });
  });

  it('presses a button onto its shadow', () => {
    // Printed styles move exactly by their shadow offset, and the shadow goes.
    const hard = resolveLook('light', { button: { style: 'hard' }, tune: { angle: 0 } }).tokens.button;
    expect(hard.press).toEqual({ x: 6, y: 0, shadow: 'none' });
    expect(hard.shadow.startsWith('6px 0 0')).toBe(true);
    expect(resolveLook('light', { button: { style: 'riso' } }).tokens.button.press).toEqual({ x: 4, y: 4, shadow: 'none' });
    // 3D keeps its 4px sink; everything else sinks a hair.
    expect(resolveLook('light', { button: { style: 'extruded' } }).tokens.button.press).toEqual({ x: 0, y: 4, shadow: 'none' });
    const glass = resolveLook('light', { button: { style: 'glass' } }).tokens.button;
    expect(glass.press).toEqual({ x: 0, y: 1, shadow: glass.shadow });
    // The CSS variables carry it to the page.
    expect(resolveLook('light', { button: { style: 'hard' } }).vars).toMatchObject({
      '--lp-btn-press-x': '4px', '--lp-btn-press-y': '4px', '--lp-btn-press-shadow': 'none',
    });
  });

  it('lets cards and buttons take different materials and corners', () => {
    const look = resolveLook('light', { button: { style: 'hard', shape: 'square' }, card: { style: 'glass' }, tune: { cardRadius: 28, avatarRadius: 0 } });
    expect(look.tokens.button).toMatchObject({ material: 'hard', radius: 0 });
    expect(look.tokens.card).toMatchObject({ material: 'glass', radius: 28 });
    expect(look.vars['--lp-avatar-r']).toBe('0%');
    // Pill buttons give cards 24px corners, as before.
    expect(resolveLook('bolt', {}).tokens.card.radius).toBe(24);
    expect(resolveLook('bolt', { tune: { btnRadius: TUNE.btnRadius.max } }).tokens.button.radius).toBe(PILL);
    expect(resolveLook('bolt', { tune: { btnRadius: 6 } }).tokens).toMatchObject({ button: { radius: 6 }, card: { radius: 6 } });
  });

  it('sets nothing the user hasn’t touched, so the site’s own sizes apply', () => {
    // The stylesheet falls back to the rem values pages always had (html is 110%).
    const plain = cssVars(resolveLook('light', {}).tokens);
    for (const v of ['--lp-size', '--lp-weight', '--lp-leading', '--lp-tracking', '--lp-gap', '--lp-width', '--lp-avatar-size']) expect(plain[v], v).toBeUndefined();
    expect(plain).toMatchObject({ '--lp-btn-h': 'auto', '--lp-items': 'center', '--lp-align': 'center' });
    const tuned = cssVars(resolveLook('light', { tune: { size: 120, weight: 800, leading: 1.8, tracking: 0.05, align: 'left', btnHeight: 64, gap: 20, width: 480, avatarSize: 120 } }).tokens);
    expect(tuned).toMatchObject({
      '--lp-size': '1.2rem', '--lp-weight': '800', '--lp-leading': '1.8', '--lp-tracking': '0.05em', '--lp-items': 'flex-start',
      '--lp-btn-h': '64px', '--lp-gap': '20px', '--lp-width': '480px', '--lp-avatar-size': '120px',
    });
  });

  it('saves only known fine-tune and card values, within the 4 KB appearance cap', () => {
    const a = cleanAppearance({ card: { style: 'hologram' as never }, tune: { size: 110, nope: 1 } as never });
    expect(a).toEqual({ tune: { size: 110 } });
    const everything = cleanAppearance({
      bg: { kind: 'silk', color: '#101010', color2: '#FF00AA', motion: true },
      button: { style: 'glass', shape: 'pill', color: '#FFFFFF', text: '#FFFFFF' },
      card: { style: 'hard' },
      font: 'Playfair Display',
      text: '#EEEEEE',
      tune: Object.fromEntries(Object.entries(TUNE).map(([k, r]) => [k, r.max])),
    });
    expect(JSON.stringify(everything).length).toBeLessThan(1024);
    // Every theme still resolves.
    for (const k of Object.keys(THEMES)) expect(resolveLook(k, everything).vars['--lp-font']).toContain('Playfair Display');
  });
});

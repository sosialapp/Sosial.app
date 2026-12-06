import { describe, expect, it } from 'vitest';
import { contrast, materialStyle, MATERIALS, readableOn, type Material } from './linkDesign';
import { cleanAppearance, fontHref, FONTS, resolveLook, THEMES } from './linkPage';
import { currentStyle, STYLES } from './linkStyles';

describe('style library', () => {
  it('has the 30 styles, each with a unique id', () => {
    expect(STYLES).toHaveLength(30);
    expect(new Set(STYLES.map((s) => s.id)).size).toBe(30);
  });

  it('stores exactly what it sets: every value survives cleanAppearance', () => {
    for (const s of STYLES) {
      // Key order aside, nothing is dropped or changed on save.
      const sorted = (o: unknown): unknown => (o && typeof o === 'object' && !Array.isArray(o) ? Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, sorted(v)])) : o);
      expect(sorted(cleanAppearance(s.appearance)), s.id).toEqual(sorted(s.appearance));
    }
  });

  it('uses every material at least once, and resolves on every style', () => {
    const used = new Set<Material>();
    for (const s of STYLES) {
      const look = resolveLook(s.theme, s.appearance);
      used.add(look.tokens.button.material);
      used.add(look.tokens.card.material);
      expect(look.vars['--lp-font'], s.id).toContain(s.appearance.font!);
    }
    expect([...used].sort()).toEqual(MATERIALS.map((m) => m.value).sort());
  });

  it('knows which style a page matches', () => {
    const editorial = STYLES.find((s) => s.id === 'editorial')!;
    expect(currentStyle(editorial.theme, structuredClone(editorial.appearance))?.id).toBe('editorial');
    expect(currentStyle(editorial.theme, { ...editorial.appearance, font: 'Lora' })).toBeNull();
    expect(currentStyle('dark', editorial.appearance)).toBeNull();
  });
});

describe('new materials', () => {
  const s = (material: Material) => ({ material, color: '#3366FF', text: '#FFFFFF', radius: 14 });

  it('draws each with no blank parts and honours "no shadow"', () => {
    for (const m of MATERIALS.map((x) => x.value)) {
      const st = materialStyle(s(m), {});
      expect(st.bg, m).toBeTruthy();
      expect(st.fg, m).toBe('#FFFFFF');
      // With shadows off, nothing casts a drop shadow (inset light may stay).
      const flat = materialStyle(s(m), { shadow: 0 });
      expect(flat.shadow.split(/,(?![^(]*\))/).every((part) => part.trim() === 'none' || part.trim().startsWith('inset')), m).toBe(true);
    }
  });

  it('puts neumorphic light and shade on opposite sides, following the light', () => {
    const st = materialStyle(s('neumorph'), {});
    expect(st.shadow).toMatch(/^6px 6px 14px color-mix\(.*#000000 22%\), -6px -6px 14px color-mix\(.*#ffffff 70%\)$/);
    expect(materialStyle(s('neumorph'), { angle: 135 }).shadow.startsWith('-6px 6px')).toBe(true);
  });

  it('gives hand-drawn its wobbly corners and the rest their radius', () => {
    expect(materialStyle(s('sketch'), {}).shape).toContain('/');
    const look = resolveLook('light', { button: { style: 'sketch' }, card: { style: 'sketch' } });
    expect(look.vars['--lp-btn-r']).toContain('255px');
    expect(look.vars['--lp-card-shape']).toContain('255px');
    // Pictures inside a wobbly card keep plain round corners.
    expect(look.vars['--lp-card-r']).toBe('18px');
    expect(resolveLook('light', { button: { style: 'clay' } }).vars['--lp-card-shape']).toBeUndefined();
  });

  it('asks Google Fonts only for weights a font has', () => {
    expect(fontHref('Archivo Black')).toContain('wght@400&');
    expect(fontHref('Space Mono')).toContain('wght@400;700&');
    expect(fontHref('Inter')).toContain('wght@400;600;700;800&');
    // The retro fonts, and a web-safe one that needs no download.
    expect(fontHref('VT323')).toContain('wght@400&');
    expect(fontHref('Press Start 2P')).toContain('wght@400&');
    expect(fontHref('Verdana')).toBeNull();
    expect(FONTS).toContain('Archivo Black');
    expect(FONTS).toContain('VT323');
  });
});

describe('readable placeholder letters', () => {
  it('measures contrast like WCAG', () => {
    expect(contrast('#000000', '#FFFFFF')).toBeCloseTo(21, 0);
    expect(contrast('#777777', '#777777')).toBe(1);
    expect(contrast('red', '#FFFFFF')).toBeNull();
  });

  it('keeps every built-in theme as it was, and fixes the case that didn’t read', () => {
    // Outline themes put the accent text colour on a circle in the button text colour.
    for (const [key, t] of Object.entries(THEMES)) {
      if (t.style !== 'outline') continue;
      expect(readableOn(t.cardFg, t.accentFg), key).toBe(t.accentFg);
    }
    // Editorial: a near-black letter on a black circle becomes white.
    expect(readableOn('#111111', '#17150F')).toBe('#FFFFFF');
    expect(readableOn('#F4F4F4', '#EEEEEE')).toBe('#111111');
  });
});

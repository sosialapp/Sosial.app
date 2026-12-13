/**
 * The link page design engine (Sosial Pages phase 1, slice 2).
 *
 *   preset (a theme) + the user's choices  →  DesignTokens  →  CSS variables
 *
 * Tokens are the one typed description of a page's look: type, colour,
 * shape, depth, spacing and motion, plus a *material* per role (buttons,
 * cards). The page renders from CSS variables (see components/linkPage.css),
 * so the look needs no JavaScript and a future per-element override is just
 * the same variables set on that element.
 *
 * Materials say how a surface is built (fill, outline, hard shadow, soft
 * shadow, glass…). Roles take materials independently, so styles combine:
 * glass cards with hard-shadow buttons. New materials (clay, neumorphism,
 * chrome…) are added in materialStyle and MATERIALS.
 *
 * Pure: no I/O, no React. Defaults reproduce the look pages had before
 * tokens existed, exactly (linkDesign.test.ts holds them to that). Sizes the
 * site sets in rem (html is 110%, so 1rem = 17.6px) stay unset until the user
 * moves them, and the stylesheet falls back to the same rem values, so an
 * untouched page renders as it always did.
 */

export type Material =
  | 'fill' | 'outline' | 'hard' | 'soft' | 'glass'
  // Phase 2: the style library.
  | 'liquid' | 'gradient' | 'clay' | 'neumorph' | 'extruded' | 'glossy' | 'chrome' | 'holo' | 'sketch' | 'riso'
  // Cut-paper, pixel and drawing surfaces.
  | 'collage' | 'pixel' | 'crayon' | 'oneline'
  // Desktop chrome, neon and pixel-RPG panels.
  | 'win95' | 'neon' | 'quest';
export const MATERIALS: { value: Material; label: string }[] = [
  { value: 'fill', label: 'Fill' },
  { value: 'outline', label: 'Outline' },
  { value: 'hard', label: 'Hard shadow' },
  { value: 'soft', label: 'Soft shadow' },
  { value: 'glass', label: 'Glass' },
  { value: 'liquid', label: 'Liquid glass' },
  { value: 'gradient', label: 'Gradient' },
  { value: 'clay', label: 'Clay' },
  { value: 'neumorph', label: 'Neumorphic' },
  { value: 'extruded', label: '3D' },
  { value: 'glossy', label: 'Glossy' },
  { value: 'chrome', label: 'Chrome' },
  { value: 'holo', label: 'Holographic' },
  { value: 'sketch', label: 'Hand-drawn' },
  { value: 'riso', label: 'Risograph' },
  { value: 'collage', label: 'Paper cutout' },
  { value: 'pixel', label: 'Pixel' },
  { value: 'crayon', label: 'Crayon' },
  { value: 'oneline', label: 'One line' },
  { value: 'win95', label: 'Windows 95' },
  { value: 'neon', label: 'Neon' },
  { value: 'quest', label: 'Pixel panel' },
];
export const isMaterial = (v: unknown): v is Material => MATERIALS.some((m) => m.value === v);

export type TextAlign = 'left' | 'center' | 'right';

/** Pill corners: any radius at or above this draws fully round ends. */
export const PILL = 999;

/**
 * Fine-tune controls: the user's adjustments on top of the preset.
 * Unset = the preset's value. Numbers are clamped to TUNE.
 */
export interface Tune {
  /** Base text size, % of the site's (100 = as before). */
  size?: number;
  /** Letter spacing, em. */
  tracking?: number;
  /** Line height, unitless. */
  leading?: number;
  /** Name/heading weight. */
  weight?: number;
  align?: TextAlign;
  /** Button corners, px (TUNE.btnRadius.max = pill). */
  btnRadius?: number;
  /** Card / panel corners, px. */
  cardRadius?: number;
  /** Profile picture corners, % (50 = circle). */
  avatarRadius?: number;
  /** Profile picture size, px. */
  avatarSize?: number;
  /** Border width on buttons and cards, px. */
  border?: number;
  /** Shadow strength, 0 (none) to 2. */
  shadow?: number;
  /** Light direction: the angle shadows fall at, degrees (90 = straight down). */
  angle?: number;
  /** Glass blur, px. */
  blur?: number;
  /** Space between blocks, px. */
  gap?: number;
  /** Page column width, px. */
  width?: number;
  /** Minimum button height, px. */
  btnHeight?: number;
  /** Animation speed multiplier (2 = twice as fast). */
  speed?: number;
  /** Button fill see-through, 0 (the material's own) to 100 (invisible fill). */
  btnTransparency?: number;
  /** Card fill see-through, 0 (the material's own) to 100 (invisible fill). */
  cardTransparency?: number;
  /** Ink of the offset shadow on hard, risograph and hand-drawn surfaces. */
  shadowColor?: string;
}

type Range = { min: number; max: number; step: number; def: number; unit: string; label: string };
/** Ranges and defaults for every fine-tune control (the editor's sliders read these). */
export const TUNE: Record<Exclude<keyof Tune, 'align' | 'shadowColor'>, Range> = {
  size: { min: 80, max: 130, step: 5, def: 100, unit: '%', label: 'Text size' },
  tracking: { min: -0.05, max: 0.2, step: 0.01, def: 0, unit: 'em', label: 'Letter spacing' },
  leading: { min: 1, max: 2, step: 0.05, def: 1.5, unit: '', label: 'Line height' },
  weight: { min: 400, max: 900, step: 100, def: 500, unit: '', label: 'Name weight' },
  btnRadius: { min: 0, max: 40, step: 1, def: 14, unit: 'px', label: 'Button corners' },
  cardRadius: { min: 0, max: 40, step: 1, def: 14, unit: 'px', label: 'Card corners' },
  avatarRadius: { min: 0, max: 50, step: 1, def: 50, unit: '%', label: 'Picture corners' },
  avatarSize: { min: 64, max: 160, step: 4, def: 104, unit: 'px', label: 'Picture size' },
  border: { min: 0, max: 6, step: 1, def: 2, unit: 'px', label: 'Border' },
  shadow: { min: 0, max: 2, step: 0.1, def: 1, unit: '×', label: 'Shadow strength' },
  angle: { min: 0, max: 359, step: 1, def: 90, unit: '°', label: 'Light direction' },
  blur: { min: 0, max: 40, step: 1, def: 16, unit: 'px', label: 'Glass blur' },
  gap: { min: 4, max: 32, step: 1, def: 13, unit: 'px', label: 'Spacing' },
  // Up to 1200: a bento grid wants room.
  width: { min: 320, max: 1200, step: 8, def: 600, unit: 'px', label: 'Page width' },
  btnHeight: { min: 40, max: 80, step: 2, def: 56, unit: 'px', label: 'Button height' },
  speed: { min: 0.25, max: 2, step: 0.05, def: 1, unit: '×', label: 'Animation speed' },
  btnTransparency: { min: 0, max: 100, step: 5, def: 0, unit: '%', label: 'Fill transparency' },
  cardTransparency: { min: 0, max: 100, step: 5, def: 0, unit: '%', label: 'Card fill transparency' },
};

const num = (v: unknown, r: Range): number | undefined => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  const clamped = Math.min(r.max, Math.max(r.min, v));
  // Snap to the step so stored values stay tidy (and small).
  return Number((Math.round((clamped - r.min) / r.step) * r.step + r.min).toFixed(4));
};

/** Keep only known, in-range fine-tune values. */
export function cleanTune(raw: unknown): Tune {
  if (!raw || typeof raw !== 'object') return {};
  const t = raw as Record<string, unknown>;
  const out: Tune = {};
  for (const key of Object.keys(TUNE) as (keyof typeof TUNE)[]) {
    const v = num(t[key], TUNE[key]);
    if (v !== undefined) out[key] = v;
  }
  if (t.align === 'left' || t.align === 'center' || t.align === 'right') out.align = t.align;
  // Shadow ink is a colour, not a range: keep it only when it is a real hex.
  if (typeof t.shadowColor === 'string' && /^#[0-9a-f]{6}$/i.test(t.shadowColor)) out.shadowColor = t.shadowColor;
  return out;
}

/** What a role's surface is drawn with. */
export interface Surface {
  material: Material;
  /** Fill (or outline) colour. */
  color: string;
  /** Text and icon colour on it. */
  text: string;
  /** Corners, px (PILL = round ends). */
  radius: number;
  /** Fill see-through multiplier: 1 = the material's own fill, 0 = none. */
  fillOpacity?: number;
}

/** The CSS a material produces for one surface. */
export interface SurfaceStyle {
  bg: string;
  fg: string;
  border: string;
  shadow: string;
  backdrop: string;
  /** Corners the material insists on (hand-drawn wobble), instead of the radius. */
  shape?: string;
  /** The ink a hard offset shadow is printed in (absent when the material has none). */
  shadowInk?: string;
}

/** WCAG contrast ratio of two #RRGGBB colours (null when either isn't one). */
export function contrast(a: string, b: string): number | null {
  const lum = (h: string) => {
    const m = /^#([0-9a-f]{6})$/i.exec(h);
    if (!m) return null;
    const [r, g, bl] = [0, 2, 4].map((i) => {
      const c = parseInt(m[1].slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [la, lb] = [lum(a), lum(b)];
  if (la === null || lb === null) return null;
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** `preferred` on `bg` if it reads (≥ 3:1), else black or white, whichever reads better. */
export function readableOn(bg: string, preferred: string): string {
  const c = contrast(bg, preferred);
  if (c === null || c >= 3) return preferred;
  return (contrast(bg, '#FFFFFF') ?? 0) >= (contrast(bg, '#111111') ?? 0) ? '#FFFFFF' : '#111111';
}

/**
 * A CSS colour mixed toward another (shades and highlights of the surface colour).
 */
const mix = (c: string, other: string, pct: number) => `color-mix(in srgb, ${c}, ${other} ${pct}%)`;

/**
 * How far a button travels when pressed, and what is left of its shadow.
 * Printed materials (hard, riso, hand-drawn) move exactly onto their offset
 * shadow, which then goes: the face lands where the shadow was, so it reads as
 * pushed into the page. 3D keeps its old 4px sink. Everything else sinks a
 * hair with its shadow.
 */
export function pressOf(material: Material, tune: Tune, shadow: string): { x: number; y: number; shadow: string } {
  const strength = tune.shadow ?? 1;
  const rad = ((tune.angle ?? 45) * Math.PI) / 180;
  const offset = (distance: number): [number, number] => {
    const d = distance * strength;
    return [Math.round(Math.cos(rad) * d) + 0, Math.round(Math.sin(rad) * d) + 0];
  };
  if (material === 'hard' || material === 'riso' || material === 'pixel' || material === 'quest') {
    if (strength <= 0) return { x: 0, y: 0, shadow };
    const [x, y] = offset(4 * Math.SQRT2);
    return { x, y, shadow: 'none' };
  }
  if (material === 'win95') {
    return { x: 1, y: 1, shadow: 'inset 1px 1px #000000, inset -1px -1px #FFFFFF, inset 2px 2px #808080, inset -2px -2px #DFDFDF' };
  }
  if (material === 'sketch') {
    if (strength <= 0) return { x: 0, y: 0, shadow };
    const [x, y] = offset(2 * Math.SQRT2);
    return { x, y, shadow: 'none' };
  }
  if (material === 'extruded') return { x: 0, y: 4, shadow: 'none' };
  if (material === 'crayon') return { x: 0, y: 1, shadow: 'none' };
  return { x: 0, y: 1, shadow };
}

/** Two hex colours blended, `pct` being the share of the second (for exported ink values). */
export function blendHex(a: string, b: string, pct: number): string {
  const read = (h: string) => {
    const m = /^#([0-9a-f]{6})$/i.exec(h);
    return m ? [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)) : null;
  };
  const ca = read(a);
  const cb = read(b);
  if (!ca || !cb) return a;
  const p = Math.min(1, Math.max(0, pct));
  return `#${ca.map((v, i) => Math.round(v + (cb[i] - v) * p).toString(16).padStart(2, '0')).join('')}`;
}

/**
 * How a surface is drawn. Shadows fall at the light angle; their size scales
 * with strength. The defaults (strength 1, each material's own angle) give
 * exactly the shadows these materials had before tokens.
 */
export function materialStyle(s: Surface, tune: Tune): SurfaceStyle {
  const strength = tune.shadow ?? 1;
  /** How much of the material's own fill survives (1 = all of it). */
  const op = s.fillOpacity ?? 1;
  /** A fill colour at the requested transparency; untouched at 1, nothing at 0. */
  const fade = (color: string) => {
    if (op >= 1) return color;
    if (op <= 0) return 'transparent';
    return `color-mix(in srgb, ${color} ${Math.round(op * 100)}%, transparent)`;
  };
  /** Ink for an offset shadow: the user's pick, else the material's own. */
  const ink = (fallback: string) => tune.shadowColor ?? fallback;
  /** A CSS length; zero is written bare, as the hand-written shadows were. */
  const len = (n: number) => (n === 0 ? '0' : `${n}px`);
  const at = (angle: number, distance: number) => {
    const rad = ((tune.angle ?? angle) * Math.PI) / 180;
    const d = distance * strength;
    // Rounded to whole pixels; `+ 0` turns -0 into 0.
    return [Math.round(Math.cos(rad) * d) + 0, Math.round(Math.sin(rad) * d) + 0];
  };
  const shadowOf = (angle: number, distance: number, blur: number, spread: number, alpha: number) => {
    if (strength <= 0) return 'none';
    const [x, y] = at(angle, distance);
    return `${len(x)} ${len(y)} ${len(Math.round(blur * strength))} ${len(spread)} rgba(0,0,0,${Number((alpha * Math.min(strength, 1.5)).toFixed(2))})`;
  };
  const width = (def: number) => tune.border ?? def;
  const line = (w: number, color: string) => (w > 0 ? `${w}px solid ${color}` : '0');
  switch (s.material) {
    case 'outline':
      return { bg: 'transparent', fg: s.text, border: line(width(2), s.color), shadow: 'none', backdrop: 'none' };
    case 'hard': {
      // A solid offset copy in the text colour (or the user's ink), 4px at 45° by default.
      const [x, y] = at(45, 4 * Math.SQRT2);
      const shadowInk = ink(s.text);
      return {
        bg: fade(s.color), fg: s.text, border: line(width(2), s.text),
        shadow: strength <= 0 ? 'none' : `${len(x)} ${len(y)} 0 ${shadowInk}`,
        backdrop: 'none',
        ...(strength <= 0 ? {} : { shadowInk }),
      };
    }
    case 'soft':
      return { bg: fade(s.color), fg: s.text, border: line(width(0), s.text), shadow: shadowOf(90, 6, 18, -8, 0.35), backdrop: 'none' };
    case 'glass': {
      // The colour mostly see-through, over a blur of what's behind.
      const blur = tune.blur ?? TUNE.blur.def;
      return {
        bg: fade(`${s.color}38`),
        fg: s.text,
        border: line(width(1), `${s.color}59`),
        shadow: shadowOf(90, 8, 24, -14, 0.45),
        backdrop: blur > 0 ? `blur(${blur}px) saturate(1.5)` : 'none',
      };
    }
    case 'liquid': {
      // Glass with depth: a lit top edge, a stronger blur and a little more colour.
      const blur = tune.blur ?? 24;
      const drop = shadowOf(90, 10, 30, -12, 0.35);
      return {
        bg: `linear-gradient(160deg, ${fade(`${s.color}4D`)}, ${fade(`${s.color}1A`)})`,
        fg: s.text,
        border: line(width(1), `${s.color}80`),
        shadow: ['inset 0 1px 0 rgba(255,255,255,0.55)', 'inset 0 -1px 0 rgba(0,0,0,0.08)', ...(drop === 'none' ? [] : [drop])].join(', '),
        backdrop: blur > 0 ? `blur(${blur}px) saturate(1.8)` : 'none',
      };
    }
    case 'gradient':
      return {
        bg: `linear-gradient(135deg, ${fade(mix(s.color, '#ffffff', 22))} 0%, ${fade(s.color)} 55%, ${fade(mix(s.color, '#000000', 18))} 100%)`,
        fg: s.text,
        border: line(width(0), s.text),
        shadow: shadowOf(90, 6, 18, -8, 0.3),
        backdrop: 'none',
      };
    case 'clay': {
      // Soft and puffy: light pressed in from the top, shade from below, a soft drop.
      const drop = shadowOf(90, 12, 24, -10, 0.35);
      return {
        bg: fade(s.color),
        fg: s.text,
        border: line(width(0), s.text),
        shadow: ['inset 0 -6px 12px rgba(0,0,0,0.18)', 'inset 0 6px 12px rgba(255,255,255,0.55)', ...(drop === 'none' ? [] : [drop])].join(', '),
        backdrop: 'none',
      };
    }
    case 'neumorph': {
      // Pressed out of the page itself: shade away from the light, a highlight toward it.
      // Looks right when the surface colour is the page colour (the Neumorphism style).
      if (strength <= 0) return { bg: fade(s.color), fg: s.text, border: line(width(0), s.text), shadow: 'none', backdrop: 'none' };
      const [x, y] = at(45, 6 * Math.SQRT2);
      const b = len(Math.round(14 * strength));
      return {
        bg: fade(s.color),
        fg: s.text,
        border: line(width(0), s.text),
        shadow: `${len(x)} ${len(y)} ${b} ${mix(s.color, '#000000', 22)}, ${len(-x)} ${len(-y)} ${b} ${mix(s.color, '#ffffff', 70)}`,
        backdrop: 'none',
      };
    }
    case 'extruded': {
      // A solid side in a darker shade, 6px deep; pressing pushes it in (linkPage.css).
      const [x, y] = at(90, 6);
      const drop = shadowOf(90, 10, 16, -6, 0.3);
      return {
        bg: fade(s.color),
        fg: s.text,
        border: line(width(0), s.text),
        shadow: strength <= 0 ? 'none' : [`${len(x)} ${len(y)} 0 ${mix(s.color, '#000000', 35)}`, ...(drop === 'none' ? [] : [drop])].join(', '),
        backdrop: 'none',
      };
    }
    case 'glossy': {
      const drop = shadowOf(90, 6, 14, -6, 0.3);
      return {
        bg: `linear-gradient(180deg, ${fade(mix(s.color, '#ffffff', 45))} 0%, ${fade(mix(s.color, '#ffffff', 10))} 48%, ${fade(s.color)} 52%, ${fade(mix(s.color, '#000000', 12))} 100%)`,
        fg: s.text,
        border: line(width(1), mix(s.color, '#000000', 20)),
        shadow: ['inset 0 1px 0 rgba(255,255,255,0.7)', ...(drop === 'none' ? [] : [drop])].join(', '),
        backdrop: 'none',
      };
    }
    case 'chrome': {
      // Polished metal, tinted a little by the surface colour.
      const drop = shadowOf(90, 6, 16, -6, 0.35);
      return {
        bg: `linear-gradient(${fade(`${s.color}22`)}, ${fade(`${s.color}22`)}), linear-gradient(180deg, ${fade('#fdfdfd')} 0%, ${fade('#d9dde2')} 22%, ${fade('#8e959e')} 50%, ${fade('#c9ced4')} 52%, ${fade('#f4f6f8')} 100%)`,
        fg: s.text,
        border: line(width(1), '#7c838c'),
        shadow: ['inset 0 1px 0 rgba(255,255,255,0.9)', ...(drop === 'none' ? [] : [drop])].join(', '),
        backdrop: 'none',
      };
    }
    case 'holo': {
      // Iridescent foil, tinted a little by the surface colour.
      const drop = shadowOf(90, 8, 20, -10, 0.25);
      return {
        bg: `linear-gradient(${fade(`${s.color}26`)}, ${fade(`${s.color}26`)}), linear-gradient(115deg, ${fade('#ffd1f3')} 0%, ${fade('#c8d8ff')} 25%, ${fade('#c2fff0')} 50%, ${fade('#fff7c2')} 75%, ${fade('#ffd1f3')} 100%)`,
        fg: s.text,
        border: line(width(1), 'rgba(255,255,255,0.8)'),
        shadow: ['inset 0 1px 0 rgba(255,255,255,0.8)', ...(drop === 'none' ? [] : [drop])].join(', '),
        backdrop: 'none',
      };
    }
    case 'sketch': {
      // Hand-drawn: an ink outline with wobbly corners and a slight offset.
      const [x, y] = at(45, 2 * Math.SQRT2);
      const shadowInk = ink(s.text);
      return {
        bg: fade(s.color),
        fg: s.text,
        border: line(width(2), s.text),
        shadow: strength <= 0 ? 'none' : `${len(x)} ${len(y)} 0 ${shadowInk}`,
        backdrop: 'none',
        ...(strength <= 0 ? {} : { shadowInk }),
        shape: '255px 15px 225px 15px / 15px 225px 15px 255px',
      };
    }
    case 'riso': {
      // Risograph: a second ink printed slightly off-register.
      const [x, y] = at(45, 4 * Math.SQRT2);
      const shadowInk = ink(blendHex(s.color, '#ff48b0', 0.6));
      return {
        bg: fade(s.color),
        fg: s.text,
        border: line(width(0), s.text),
        shadow: strength <= 0 ? 'none' : `${len(x)} ${len(y)} 0 ${shadowInk}`,
        backdrop: 'none',
        ...(strength <= 0 ? {} : { shadowInk }),
      };
    }
    case 'collage': {
      // Cut paper laid on paper: a sheet with a faint fibre, cut a little
      // unevenly by hand, lifted off the page by a soft paper shadow.
      const fibre = `<svg xmlns='http://www.w3.org/2000/svg' width='120' height='120'><filter id='f'><feTurbulence type='fractalNoise' baseFrequency='.85' numOctaves='2' seed='7' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 .09 0 0 0 0 .07 0 0 0 0 .05 0 0 0 .55 -.27'/></filter><rect width='120' height='120' filter='url(#f)'/></svg>`;
      const [x, y] = at(90, 1.5);
      const drop = shadowOf(90, 7, 14, -6, 0.32);
      return {
        bg: `url("data:image/svg+xml,${encodeURIComponent(fibre)}") 0 0 / 120px 120px, ${fade(s.color)}`,
        fg: s.text,
        border: line(width(0), s.text),
        shadow: drop === 'none' ? 'none' : `${len(x)} ${len(y)} 0 rgba(23,19,14,0.14), ${drop}`,
        backdrop: 'none',
        shape: '3px 11px 4px 9px / 10px 3px 12px 4px',
      };
    }
    case 'pixel': {
      // 8-bit: flat colour with a lit top row and a shaded bottom row, a
      // dark squared outline and a solid stepped shadow, all on the grid.
      const [x, y] = at(45, 4 * Math.SQRT2);
      const outline = blendHex(s.color, '#000000', 0.72);
      const shadowInk = ink(outline);
      const bevel = 'inset 0 3px 0 rgba(255,255,255,0.32), inset 0 -3px 0 rgba(0,0,0,0.22)';
      return {
        bg: fade(s.color),
        fg: s.text,
        border: line(width(2), outline),
        shadow: strength <= 0 ? bevel : `${bevel}, ${len(x)} ${len(y)} 0 ${shadowInk}`,
        backdrop: 'none',
        ...(strength <= 0 ? {} : { shadowInk }),
        shape: '0',
      };
    }
    case 'crayon': {
      // Wax on paper, no shadow: streaky colour with the paper's tooth
      // showing through as light flecks, and a darker waxy edge.
      const wax = `<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160'><filter id='t'><feTurbulence type='fractalNoise' baseFrequency='.09 .7' numOctaves='3' seed='3' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 -5.5 1.95'/></filter><filter id='d'><feTurbulence type='fractalNoise' baseFrequency='.12 1.2' numOctaves='2' seed='9' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 .9 -.55'/></filter><rect width='160' height='160' filter='url(#t)'/><rect width='160' height='160' filter='url(#d)'/></svg>`;
      return {
        bg: `url("data:image/svg+xml,${encodeURIComponent(wax)}") 0 0 / 160px 160px, ${fade(s.color)}`,
        fg: s.text,
        border: line(width(2), blendHex(s.color, '#2A1A0E', 0.42)),
        shadow: 'none',
        backdrop: 'none',
        shape: '16px 9px 14px 11px / 11px 15px 9px 16px',
      };
    }
    case 'oneline': {
      // One continuous ink line: no fill, no shadow, just a thin drawn border.
      return {
        bg: fade(s.color),
        fg: s.text,
        border: line(width(1.5), s.text),
        shadow: 'none',
        backdrop: 'none',
      };
    }
    case 'win95': {
      // A raised grey control: light catches the top-left, the bottom-right
      // falls into shadow. Pressing sinks it (pressOf below).
      const bevel = 'inset -1px -1px #000000, inset 1px 1px #FFFFFF, inset -2px -2px #808080, inset 2px 2px #DFDFDF';
      return {
        bg: fade(s.color),
        fg: s.text,
        border: line(width(1), '#000000'),
        shadow: strength <= 0 ? 'none' : bevel,
        backdrop: 'none',
      };
    }
    case 'neon': {
      // Dark glass with a lit edge: the surface colour is the neon tube.
      const glass = op <= 0 ? 'transparent' : `rgba(8,6,18,${(0.72 * op).toFixed(2)})`;
      const glow = Math.round(14 * Math.max(strength, 0.2));
      return {
        bg: glass,
        fg: s.text,
        border: line(width(1.5), s.color),
        shadow: strength <= 0 ? 'none' : `0 0 ${glow}px ${s.color}80, inset 0 0 12px ${s.color}30`,
        backdrop: 'blur(6px) saturate(1.3)',
      };
    }
    case 'quest': {
      // A game panel: light fill, a dark two-pixel border and a chunky offset.
      const [x, y] = at(45, 3.5 * Math.SQRT2);
      const shadowInk = ink('#2A2350');
      return {
        bg: fade(s.color),
        fg: s.text,
        border: line(width(2), shadowInk),
        shadow: strength <= 0 ? 'none' : `${len(x)} ${len(y)} 0 ${shadowInk}`,
        backdrop: 'none',
        ...(strength <= 0 ? {} : { shadowInk }),
      };
    }
    default:
      return { bg: fade(s.color), fg: s.text, border: line(width(0), s.text), shadow: 'none', backdrop: 'none' };
  }
}

/** Everything the page's CSS reads. */
export interface DesignTokens {
  font: string;
  text: string;
  muted: string;
  accent: string;
  accentText: string;
  /** null = the site's own size (each field below likewise: null = unset, the stylesheet's fallback). */
  size: number | null;
  tracking: number | null;
  leading: number | null;
  weight: number | null;
  align: TextAlign;
  button: Surface & SurfaceStyle & { height: number | null; press: { x: number; y: number; shadow: string } };
  card: Surface & SurfaceStyle;
  avatar: { size: number | null; radius: number };
  gap: number | null;
  width: number | null;
  speed: number;
}

export function buildTokens(input: {
  font: string;
  text: string;
  muted: string;
  accent: string;
  accentText: string;
  /** The page's background colour, for transparent (outline) surfaces. */
  background?: string;
  button: Surface;
  card: Omit<Surface, 'radius'> & { radius?: number };
  tune: Tune;
}): DesignTokens {
  const { tune } = input;
  const btnRadius = tune.btnRadius === undefined ? input.button.radius : tune.btnRadius >= TUNE.btnRadius.max ? PILL : tune.btnRadius;
  // Cards follow the buttons' corners, but never pill-round (a tall card can't be a pill).
  const cardRadius = tune.cardRadius ?? input.card.radius ?? (btnRadius >= PILL ? 24 : btnRadius);
  const button = { ...input.button, radius: btnRadius, fillOpacity: tune.btnTransparency === undefined ? 1 : 1 - tune.btnTransparency / 100 };
  const card = { ...input.card, radius: cardRadius, fillOpacity: tune.cardTransparency === undefined ? 1 : 1 - tune.cardTransparency / 100 };
  /** The text colour with the better contrast against the page, for a surface with no fill. */
  const onPage = (preferred: string, fallback: string) => {
    if (!input.background) return preferred;
    const a = contrast(preferred, input.background);
    const b = contrast(fallback, input.background);
    return a !== null && (b === null || a >= b) ? preferred : fallback;
  };
  const buttonStyle = materialStyle(button, tune);
  if (buttonStyle.bg === 'transparent') buttonStyle.fg = onPage(buttonStyle.fg, input.text);
  const cardStyle = materialStyle(card, tune);
  if (cardStyle.bg === 'transparent') cardStyle.fg = onPage(cardStyle.fg, input.text);
  return {
    font: input.font,
    text: input.text,
    muted: input.muted,
    accent: input.accent,
    accentText: input.accentText,
    size: tune.size ?? null,
    tracking: tune.tracking ?? null,
    leading: tune.leading ?? null,
    weight: tune.weight ?? null,
    align: tune.align ?? 'center',
    button: {
      ...button,
      ...buttonStyle,
      height: tune.btnHeight ?? null,
      press: pressOf(button.material, tune, buttonStyle.shadow),
    },
    card: { ...card, ...cardStyle },
    avatar: { size: tune.avatarSize ?? null, radius: tune.avatarRadius ?? TUNE.avatarRadius.def },
    gap: tune.gap ?? null,
    width: tune.width ?? null,
    speed: tune.speed ?? TUNE.speed.def,
  };
}

const px = (n: number) => `${n}px`;

/**
 * A per-element look (Sosial Pages phase 2): the page's surface for a role
 * with some of it replaced, as the CSS variables that role reads. Set on one
 * element, they override the page's for that element only.
 */
export function overrideVars(
  role: 'btn' | 'card',
  base: Surface,
  over: { material?: Material; color?: string; text?: string; opacity?: number },
  tune: Tune,
): Record<string, string> {
  const surface: Surface = {
    material: over.material ?? base.material,
    color: over.color ?? base.color,
    text: over.text ?? base.text,
    radius: base.radius,
    fillOpacity: over.opacity !== undefined ? Math.min(1, Math.max(0, over.opacity / 100)) : base.fillOpacity,
  };
  const st = materialStyle(surface, tune);
  const press = pressOf(surface.material, tune, st.shadow);
  return {
    [`--lp-${role}-bg`]: st.bg,
    [`--lp-${role}-fg`]: st.fg,
    [`--lp-${role}-border`]: st.border,
    [`--lp-${role}-shadow`]: st.shadow,
    [`--lp-${role}-backdrop`]: st.backdrop,
    ...(role === 'btn'
      ? { '--lp-btn-press-x': px(press.x), '--lp-btn-press-y': px(press.y), '--lp-btn-press-shadow': press.shadow }
      : {}),
    ...(st.shape ? { [role === 'btn' ? '--lp-btn-r' : '--lp-card-shape']: st.shape } : {}),
  };
}

/**
 * The CSS variables a page (or, later, one element) sets. Read by
 * components/linkPage.css; a variable left out falls back there to what the
 * page had before tokens.
 */
export function cssVars(t: DesignTokens): Record<string, string> {
  const set = (name: string, v: string | null) => (v === null ? {} : { [name]: v });
  // Buy buttons sit on cards: the accent when it stands out from the card,
  // else the card's own text colour with the card colour on it.
  const accentShows = (contrast(t.accent, t.card.color) ?? 3) >= 2;
  return {
    '--lp-buy-bg': accentShows ? t.accent : t.card.fg,
    '--lp-buy-fg': accentShows ? t.accentText : readableOn(t.card.fg, t.card.color),
    '--lp-font': `'${t.font}', ui-sans-serif, system-ui, sans-serif`,
    '--lp-text': t.text,
    '--lp-muted': t.muted,
    '--lp-accent': t.accent,
    '--lp-accent-fg': t.accentText,
    ...set('--lp-size', t.size === null ? null : `${t.size / 100}rem`),
    ...set('--lp-weight', t.weight === null ? null : String(t.weight)),
    ...set('--lp-tracking', t.tracking === null ? null : `${t.tracking}em`),
    ...set('--lp-leading', t.leading === null ? null : String(t.leading)),
    '--lp-align': t.align,
    '--lp-items': t.align === 'left' ? 'flex-start' : t.align === 'right' ? 'flex-end' : 'center',
    ...set('--lp-gap', t.gap === null ? null : px(t.gap)),
    ...set('--lp-width', t.width === null ? null : px(t.width)),
    '--lp-speed': String(t.speed),
    '--lp-btn-bg': t.button.bg,
    '--lp-btn-fg': t.button.fg,
    '--lp-btn-border': t.button.border,
    '--lp-btn-shadow': t.button.shadow,
    '--lp-btn-backdrop': t.button.backdrop,
    '--lp-btn-r': t.button.shape ?? px(t.button.radius),
    '--lp-btn-h': t.button.height === null ? 'auto' : px(t.button.height),
    '--lp-btn-press-x': px(t.button.press.x),
    '--lp-btn-press-y': px(t.button.press.y),
    '--lp-btn-press-shadow': t.button.press.shadow,
    '--lp-card-bg': t.card.bg,
    '--lp-card-fg': t.card.fg,
    '--lp-card-border': t.card.border,
    '--lp-card-shadow': t.card.shadow,
    '--lp-card-backdrop': t.card.backdrop,
    // Inner corners (pictures in a card) follow --lp-card-r, so a wobbly card keeps round ones.
    '--lp-card-r': t.card.shape ? '18px' : px(t.card.radius),
    ...set('--lp-card-shape', t.card.shape ?? null),
    ...set('--lp-avatar-size', t.avatar.size === null ? null : px(t.avatar.size)),
    '--lp-avatar-r': `${t.avatar.radius}%`,
  };
}

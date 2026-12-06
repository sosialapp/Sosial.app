/**
 * Motion presets (Sosial Pages phase 3, slice 1): how blocks arrive and how
 * they answer the pointer. Pure CSS (components/linkPage.css), so pages
 * render on the server and animate with no JavaScript; animations move and
 * fade only (no reflow), and reduced motion turns them all off.
 *
 *   page   appearance.motion  { enter, stagger, hover, ease, intensity,
 *                                reveal, parallax, magnetic, spotlight }
 *
 * The last four (slice 2) need the browser: components/LinkInteractions,
 * rendered only on pages that turn one on.
 *   block  style.enter / style.hover   ('page' = follow the page; 'none' = off)
 *
 * Unset = what pages had before: no entrance, and the small lift on hover.
 * Pure: shared by the editor, the public page and the tests.
 */

export const ENTRANCES = [
  { value: 'fade', label: 'Fade' },
  { value: 'rise', label: 'Rise' },
  { value: 'drop', label: 'Drop' },
  { value: 'zoom', label: 'Zoom' },
  { value: 'blur', label: 'Blur in' },
  { value: 'flip', label: 'Flip' },
  { value: 'pop', label: 'Pop' },
] as const;
export type Entrance = (typeof ENTRANCES)[number]['value'];

export const HOVERS = [
  { value: 'lift', label: 'Lift' },
  { value: 'scale', label: 'Grow' },
  { value: 'glow', label: 'Glow' },
  { value: 'shine', label: 'Shine' },
  { value: 'tilt', label: 'Tilt' },
  { value: 'bounce', label: 'Bounce' },
  { value: 'wiggle', label: 'Wiggle' },
  { value: 'float', label: 'Float' },
] as const;
export type Hover = (typeof HOVERS)[number]['value'];

export const EASES = [
  { value: 'smooth', label: 'Smooth' },
  { value: 'spring', label: 'Spring' },
  { value: 'sharp', label: 'Sharp' },
] as const;
export type Ease = (typeof EASES)[number]['value'];

/** CSS timing functions for each ease. */
export const EASE_CSS: Record<Ease, string> = {
  smooth: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
  spring: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
  sharp: 'cubic-bezier(0.4, 0, 0.2, 1)',
};

export const INTENSITY = { min: 0.5, max: 2, step: 0.25, def: 1 };

export interface PageMotion {
  enter?: Entrance;
  /** Blocks arrive one after another. */
  stagger?: boolean;
  hover?: Hover | 'none';
  ease?: Ease;
  /** How far things move (0.5 = subtle, 2 = big). */
  intensity?: number;
  /** The entrance plays as each block scrolls into view, not all on load. */
  reveal?: boolean;
  /** A picture, pattern or gradient background drifts slower than the page. */
  parallax?: boolean;
  /** Buttons lean toward the mouse. */
  magnetic?: boolean;
  /** A soft light follows the mouse over the background. */
  spotlight?: boolean;
}

/** The effects that need the browser (components/LinkInteractions). */
export const INTERACTIONS = ['reveal', 'parallax', 'magnetic', 'spotlight'] as const;
export type Interaction = (typeof INTERACTIONS)[number];

/** A block's own motion: 'page' (or unset) follows the page, 'none' turns it off. */
export interface BlockMotion {
  enter?: Entrance | 'none';
  hover?: Hover | 'none';
}

const isEntrance = (v: unknown): v is Entrance => ENTRANCES.some((e) => e.value === v);
const isHover = (v: unknown): v is Hover => HOVERS.some((h) => h.value === v);

export function cleanPageMotion(raw: unknown): PageMotion {
  if (!raw || typeof raw !== 'object') return {};
  const r = raw as Record<string, unknown>;
  const out: PageMotion = {};
  if (isEntrance(r.enter)) out.enter = r.enter;
  if (r.stagger === true) out.stagger = true;
  if (isHover(r.hover) || r.hover === 'none') out.hover = r.hover as Hover | 'none';
  if (EASES.some((e) => e.value === r.ease)) out.ease = r.ease as Ease;
  if (typeof r.intensity === 'number' && Number.isFinite(r.intensity)) {
    const v = Math.min(INTENSITY.max, Math.max(INTENSITY.min, r.intensity));
    const snapped = Math.round((v - INTENSITY.min) / INTENSITY.step) * INTENSITY.step + INTENSITY.min;
    if (snapped !== INTENSITY.def) out.intensity = snapped;
  }
  for (const k of INTERACTIONS) if (r[k] === true) out[k] = true;
  // Reveal on scroll is a way of playing the entrance: none, nothing to reveal.
  if (!out.enter) delete out.reveal;
  return out;
}

/** Which browser effects a page uses (empty = no script on the page). */
export function interactionsOf(m: PageMotion): Interaction[] {
  return INTERACTIONS.filter((k) => m[k]);
}

export function cleanBlockMotion(raw: unknown): BlockMotion {
  if (!raw || typeof raw !== 'object') return {};
  const r = raw as Record<string, unknown>;
  const out: BlockMotion = {};
  if (isEntrance(r.enter) || r.enter === 'none') out.enter = r.enter as Entrance | 'none';
  if (isHover(r.hover) || r.hover === 'none') out.hover = r.hover as Hover | 'none';
  return out;
}

/** What one block does: its own choice, else the page's. Null = nothing / the default lift. */
export function blockMotion(page: PageMotion, block: BlockMotion): { enter: Entrance | null; hover: Hover | 'none' | null } {
  const enter = block.enter === 'none' ? null : block.enter ?? page.enter ?? null;
  const hover = block.hover ?? page.hover ?? null;
  return { enter, hover };
}

/** The page-wide CSS variables motion needs (only when motion is set). */
export function motionVars(m: PageMotion): Record<string, string> {
  return {
    '--lp-ease': EASE_CSS[m.ease ?? 'smooth'],
    '--lp-int': String(m.intensity ?? INTENSITY.def),
  };
}

/** True when a page uses any motion setting (so markup without it stays exactly as before). */
export const hasMotion = (m: PageMotion) => Object.keys(m).length > 0;

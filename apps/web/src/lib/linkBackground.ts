/**
 * Background extras (Sosial Pages phase 2, slice 3), stored in the page's
 * appearance next to `bg`:
 *
 *   bgFx       an overlay over any background (a colour at some strength,
 *              optionally fading in from the top) and a blur for a picture
 *              or video background
 *   bgDesktop  a different background on wide screens (a colour, gradient,
 *              pattern or picture; the phone background stays as it is)
 *
 * Unset = nothing added: the page renders exactly as before. Pure.
 */

/** Background kinds a desktop background can be (no video or motion: those are the phone's). */
export const DESKTOP_BG_KINDS = ['flat', 'gradient', 'image', 'stripe', 'waves', 'zigzag', 'grid'] as const;
export type DesktopBgKind = (typeof DESKTOP_BG_KINDS)[number];

export interface BgOverlay {
  color: string;
  /** 0.05–0.9 */
  opacity: number;
  /** Fade in from the top instead of an even wash. */
  fade?: boolean;
}

export interface BgFx {
  overlay?: BgOverlay;
  /** Blur of a picture or video background, px (1–30). */
  blur?: number;
}

export interface BgDesktop {
  kind: DesktopBgKind;
  color: string;
  color2?: string;
  media_id?: string;
}

export const OVERLAY = { min: 0.05, max: 0.9, step: 0.05 };
export const BLUR = { min: 1, max: 30, step: 1 };
/** Wider than this, the public page uses the desktop background. */
export const DESKTOP_MIN_PX = 768;

const HEX = /^#[0-9a-f]{6}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const onStep = (v: number, r: { min: number; max: number; step: number }) =>
  Number((Math.round((Math.min(r.max, Math.max(r.min, v)) - r.min) / r.step) * r.step + r.min).toFixed(4));

export function cleanBgFx(raw: unknown): BgFx {
  if (!raw || typeof raw !== 'object') return {};
  const r = raw as Record<string, unknown>;
  const out: BgFx = {};
  const o = r.overlay as Record<string, unknown> | undefined;
  if (o && typeof o === 'object' && typeof o.color === 'string' && HEX.test(o.color) && typeof o.opacity === 'number' && Number.isFinite(o.opacity) && o.opacity > 0) {
    out.overlay = { color: o.color, opacity: onStep(o.opacity, OVERLAY), ...(o.fade === true ? { fade: true } : {}) };
  }
  if (typeof r.blur === 'number' && Number.isFinite(r.blur) && r.blur >= BLUR.min) out.blur = onStep(r.blur, BLUR);
  return out;
}

export function cleanBgDesktop(raw: unknown): BgDesktop | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (!(DESKTOP_BG_KINDS as readonly string[]).includes(r.kind as string) || typeof r.color !== 'string' || !HEX.test(r.color)) return undefined;
  const kind = r.kind as DesktopBgKind;
  if (kind === 'image' && !(typeof r.media_id === 'string' && UUID.test(r.media_id))) return undefined;
  return {
    kind,
    color: r.color,
    ...(kind !== 'flat' && kind !== 'image' && typeof r.color2 === 'string' && HEX.test(r.color2) ? { color2: r.color2 } : {}),
    ...(kind === 'image' ? { media_id: r.media_id as string } : {}),
  };
}

/** The overlay as a CSS background: an even wash, or a fade from the top. */
export function overlayCss(o: BgOverlay): string {
  const a = Math.round(o.opacity * 255).toString(16).padStart(2, '0');
  return o.fade ? `linear-gradient(180deg, ${o.color}${a} 0%, ${o.color}00 70%)` : `${o.color}${a}`;
}

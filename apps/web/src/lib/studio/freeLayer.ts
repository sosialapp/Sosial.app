/**
 * Free layer: Canva-style elements (text boxes, shapes, images) drawn on top
 * of a post template. The template keeps its auto-flow layout; these sit
 * wherever they are put.
 *
 * SHARED FILE. Byte-identical copies live at:
 *   src/utils/freeLayer.ts              (mobile)
 *   apps/web/src/lib/studio/freeLayer.ts (web)
 * src/utils/freeLayer.test.ts fails if they drift, so edit one and copy it.
 * Pure logic only: no React, no imports.
 *
 * Units: design units. The canvas is 340 wide and 340 × ratio tall, the same
 * space the rest of the studio uses, so a design syncs across devices as-is.
 * Array order is stacking order: index 0 is the bottom layer.
 */

export type FreeKind = 'text' | 'shape' | 'image';
export type ShapeKind = 'rect' | 'ellipse' | 'triangle' | 'star' | 'line';
export type TextAlign = 'left' | 'center' | 'right';

export interface FreeElement {
  id: string;
  kind: FreeKind;
  /** Layer name shown in the layers panel; absent = derived from content. */
  name?: string;
  /** Unrotated box, top-left corner. For text, h is the last estimate: the
   *  text box grows with its content and renderers measure the real height. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Degrees, -180..180, around the box centre. */
  rotate?: number;
  /** 0.05-1, absent = opaque. */
  opacity?: number;
  locked?: boolean;
  hidden?: boolean;
  /** Elements sharing a groupId select, move and scale together. */
  groupId?: string;

  // text
  text?: string;
  /** Font id from the studio's font list (FontId on both apps). */
  font?: string;
  size?: number;
  color?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  align?: TextAlign;
  /** Line height multiplier, 0.8-2.5. */
  lineHeight?: number;
  /** Letter spacing, design units. */
  spacing?: number;
  /** Highlight behind the text box; absent = none. */
  bg?: string;

  // shape
  shape?: ShapeKind;
  fill?: string;
  stroke?: string;
  strokeW?: number;

  // shape (rect) + image + text highlight
  radius?: number;

  // image
  uri?: string;
  fit?: 'cover' | 'contain';
  flipX?: boolean;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Pt {
  x: number;
  y: number;
}

/** Real height of an element (renderers pass measured text heights). */
export type Sizer = (el: FreeElement) => number;
export const modelH: Sizer = (el) => el.h;

export type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

export interface Guide {
  /** 'x' = a vertical line at x = at; 'y' = a horizontal line at y = at. */
  axis: 'x' | 'y';
  at: number;
  from: number;
  to: number;
}

/* --------------------------------- ids ---------------------------------- */

let seq = 0;
export function fid(prefix = 'el'): string {
  seq = (seq + 1) % 1e6;
  return `${prefix}_${Date.now().toString(36)}${seq.toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`;
}

/* ------------------------------- factories ------------------------------ */

export const TEXT_PRESETS = {
  heading: { label: 'Add a heading', size: 30, bold: true, w: 260 },
  subheading: { label: 'Add a subheading', size: 19, bold: true, w: 230 },
  body: { label: 'Add a little bit of body text', size: 13, bold: false, w: 210 },
} as const;
export type TextPreset = keyof typeof TEXT_PRESETS;

/** Height estimate before the renderer measures it (≈0.55em per glyph). */
export function estimateTextH(el: Pick<FreeElement, 'text' | 'size' | 'w' | 'lineHeight' | 'spacing'>): number {
  const size = el.size ?? 16;
  const perLine = Math.max(1, Math.floor(el.w / (size * 0.55 + (el.spacing ?? 0))));
  const lines = (el.text ?? '').split('\n').reduce((n, ln) => n + Math.max(1, Math.ceil(ln.length / perLine)), 0);
  return Math.ceil(Math.max(1, lines) * size * (el.lineHeight ?? 1.25));
}

export function newText(preset: TextPreset, W: number, H: number, font = 'jakarta'): FreeElement {
  const p = TEXT_PRESETS[preset];
  const w = Math.min(p.w, W - 24);
  const el: FreeElement = {
    id: fid('txt'), kind: 'text', x: 0, y: 0, w, h: 0,
    text: p.label, font, size: p.size, color: '#111111', bold: p.bold, italic: false,
    align: 'center', lineHeight: 1.2,
  };
  el.h = estimateTextH(el);
  el.x = Math.round((W - w) / 2);
  el.y = Math.round((H - el.h) / 2);
  return el;
}

export const SHAPES: { shape: ShapeKind; label: string; radius?: number }[] = [
  { shape: 'rect', label: 'Square' },
  { shape: 'rect', label: 'Rounded', radius: 18 },
  { shape: 'ellipse', label: 'Circle' },
  { shape: 'triangle', label: 'Triangle' },
  { shape: 'star', label: 'Star' },
  { shape: 'line', label: 'Line' },
];

export function newShape(shape: ShapeKind, W: number, H: number, radius?: number): FreeElement {
  const line = shape === 'line';
  const w = line ? 160 : 110;
  const h = line ? 12 : 110;
  return {
    id: fid('shp'), kind: 'shape', shape,
    x: Math.round((W - w) / 2), y: Math.round((H - h) / 2), w, h,
    fill: line ? undefined : '#4D7CFE',
    stroke: line ? '#111111' : undefined,
    strokeW: line ? 4 : 0,
    ...(radius ? { radius } : {}),
  };
}

/** aspect = natural width / height of the picked image. */
export function newImage(uri: string, aspect: number, W: number, H: number): FreeElement {
  const a = aspect > 0 && Number.isFinite(aspect) ? aspect : 1;
  let w = Math.min(200, W * 0.6);
  let h = w / a;
  const maxH = H * 0.6;
  if (h > maxH) {
    h = maxH;
    w = h * a;
  }
  return {
    id: fid('img'), kind: 'image', uri, fit: 'cover',
    x: Math.round((W - w) / 2), y: Math.round((H - h) / 2), w: Math.round(w), h: Math.round(h),
  };
}

export function displayName(el: FreeElement): string {
  if (el.name?.trim()) return el.name.trim();
  if (el.kind === 'text') return (el.text ?? '').trim().split('\n')[0].slice(0, 28) || 'Text';
  if (el.kind === 'image') return 'Image';
  const s = SHAPES.find((x) => x.shape === el.shape && !!x.radius === !!el.radius) ?? SHAPES.find((x) => x.shape === el.shape);
  return s?.label ?? 'Shape';
}

/* ------------------------------ shape paths ----------------------------- */

const f = (v: number) => Math.round(v * 100) / 100;

/** SVG path for a shape in a w × h box (inset by half the stroke so strokes
 *  never clip). Both renderers draw it: <path d> on web, <Path d> on mobile. */
export function shapePath(shape: ShapeKind, w: number, h: number, radius = 0, strokeW = 0): string {
  const i = shape === 'line' ? 0 : strokeW / 2;
  const x0 = i, y0 = i, x1 = w - i, y1 = h - i;
  const cw = Math.max(0, x1 - x0), ch = Math.max(0, y1 - y0);
  switch (shape) {
    case 'line':
      return `M${f(0)},${f(h / 2)} L${f(w)},${f(h / 2)}`;
    case 'ellipse': {
      const rx = cw / 2, ry = ch / 2, cx = x0 + rx, cy = y0 + ry;
      return `M${f(cx - rx)},${f(cy)} A${f(rx)},${f(ry)} 0 1,0 ${f(cx + rx)},${f(cy)} A${f(rx)},${f(ry)} 0 1,0 ${f(cx - rx)},${f(cy)} Z`;
    }
    case 'triangle':
      return `M${f(x0 + cw / 2)},${f(y0)} L${f(x1)},${f(y1)} L${f(x0)},${f(y1)} Z`;
    case 'star': {
      const cx = x0 + cw / 2, cy = y0 + ch / 2, ro = 1, ri = 0.45;
      const pts: string[] = [];
      for (let k = 0; k < 10; k++) {
        const r = k % 2 === 0 ? ro : ri;
        const a = -Math.PI / 2 + (k * Math.PI) / 5;
        pts.push(`${f(cx + Math.cos(a) * r * (cw / 2))},${f(cy + Math.sin(a) * r * (ch / 2))}`);
      }
      return `M${pts.join(' L')} Z`;
    }
    case 'rect':
    default: {
      const r = Math.max(0, Math.min(radius, cw / 2, ch / 2));
      if (!r) return `M${f(x0)},${f(y0)} L${f(x1)},${f(y0)} L${f(x1)},${f(y1)} L${f(x0)},${f(y1)} Z`;
      return (
        `M${f(x0 + r)},${f(y0)} L${f(x1 - r)},${f(y0)} A${f(r)},${f(r)} 0 0,1 ${f(x1)},${f(y0 + r)} ` +
        `L${f(x1)},${f(y1 - r)} A${f(r)},${f(r)} 0 0,1 ${f(x1 - r)},${f(y1)} ` +
        `L${f(x0 + r)},${f(y1)} A${f(r)},${f(r)} 0 0,1 ${f(x0)},${f(y1 - r)} ` +
        `L${f(x0)},${f(y0 + r)} A${f(r)},${f(r)} 0 0,1 ${f(x0 + r)},${f(y0)} Z`
      );
    }
  }
}

/* ------------------------------- geometry ------------------------------- */

const rad = (deg: number) => (deg * Math.PI) / 180;
const rot = (p: Pt, deg: number): Pt => {
  const c = Math.cos(rad(deg)), s = Math.sin(rad(deg));
  return { x: p.x * c - p.y * s, y: p.x * s + p.y * c };
};

export const boxOf = (el: FreeElement, hOf: Sizer = modelH): Box => ({ x: el.x, y: el.y, w: el.w, h: hOf(el) });
export const centerOf = (b: Box): Pt => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

/** World-space corners of a box rotated around its centre (nw, ne, se, sw). */
export function cornersOf(b: Box, deg = 0): Pt[] {
  const c = centerOf(b);
  return [
    { x: -b.w / 2, y: -b.h / 2 },
    { x: b.w / 2, y: -b.h / 2 },
    { x: b.w / 2, y: b.h / 2 },
    { x: -b.w / 2, y: b.h / 2 },
  ].map((p) => {
    const q = rot(p, deg);
    return { x: c.x + q.x, y: c.y + q.y };
  });
}

/** Axis-aligned bounds of a rotated box. */
export function aabb(b: Box, deg = 0): Box {
  if (!deg) return { ...b };
  const cs = cornersOf(b, deg);
  const xs = cs.map((p) => p.x), ys = cs.map((p) => p.y);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

export const elBounds = (el: FreeElement, hOf: Sizer = modelH): Box => aabb(boxOf(el, hOf), el.rotate ?? 0);

export function unionBox(boxes: Box[]): Box | null {
  if (!boxes.length) return null;
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  const x2 = Math.max(...boxes.map((b) => b.x + b.w));
  const y2 = Math.max(...boxes.map((b) => b.y + b.h));
  return { x, y, w: x2 - x, h: y2 - y };
}

/** Is the point inside the element's rotated box (with a little slop)? */
export function containsPoint(el: FreeElement, p: Pt, hOf: Sizer = modelH, slop = 0): boolean {
  const b = boxOf(el, hOf);
  const c = centerOf(b);
  const q = rot({ x: p.x - c.x, y: p.y - c.y }, -(el.rotate ?? 0));
  // Thin shapes (lines) get a fatter target.
  const hw = b.w / 2 + slop, hh = Math.max(b.h / 2, el.shape === 'line' ? 8 : 0) + slop;
  return Math.abs(q.x) <= hw && Math.abs(q.y) <= hh;
}

/** Topmost visible element under the point. */
export function hitTest(els: FreeElement[], p: Pt, hOf: Sizer = modelH, slop = 0): FreeElement | null {
  for (let i = els.length - 1; i >= 0; i--) {
    const el = els[i];
    if (el.hidden) continue;
    if (containsPoint(el, p, hOf, slop)) return el;
  }
  return null;
}

const intersects = (a: Box, b: Box) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

/** Ids of the visible, unlocked elements a marquee rectangle touches. */
export function inMarquee(els: FreeElement[], m: Box, hOf: Sizer = modelH): string[] {
  return els.filter((el) => !el.hidden && !el.locked && intersects(elBounds(el, hOf), m)).map((el) => el.id);
}

export const normRect = (a: Pt, b: Pt): Box => ({
  x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y),
});

/* ------------------------------- selection ------------------------------ */

/** Selecting one member of a group selects the whole group. */
export function expandGroups(els: FreeElement[], ids: string[]): string[] {
  const groups = new Set(els.filter((e) => ids.includes(e.id) && e.groupId).map((e) => e.groupId!));
  const out = els.filter((e) => ids.includes(e.id) || (e.groupId && groups.has(e.groupId))).map((e) => e.id);
  return out;
}

export function selectionBounds(els: FreeElement[], ids: string[], hOf: Sizer = modelH): Box | null {
  return unionBox(els.filter((e) => ids.includes(e.id)).map((e) => elBounds(e, hOf)));
}

/** Movable units in a selection: each group is one unit, loose elements one each. */
export function unitsOf(els: FreeElement[], ids: string[]): string[][] {
  const out: string[][] = [];
  const seen = new Map<string, string[]>();
  for (const el of els) {
    if (!ids.includes(el.id)) continue;
    if (el.groupId) {
      const g = seen.get(el.groupId);
      if (g) g.push(el.id);
      else {
        const arr = [el.id];
        seen.set(el.groupId, arr);
        out.push(arr);
      }
    } else out.push([el.id]);
  }
  return out;
}

/* -------------------------------- snapping ------------------------------ */

/**
 * Snap a moving box to the canvas edges / centre lines and to other boxes'
 * edges and centres. Returns the correction to add to the move and the
 * guide lines to draw. tol is in design units.
 */
export function snapMove(moving: Box, others: Box[], W: number, H: number, tol: number): { dx: number; dy: number; guides: Guide[] } {
  const mx = [moving.x, moving.x + moving.w / 2, moving.x + moving.w];
  const my = [moving.y, moving.y + moving.h / 2, moving.y + moving.h];
  type Cand = { at: number; box: Box | null };
  const cx: Cand[] = [{ at: 0, box: null }, { at: W / 2, box: null }, { at: W, box: null }];
  const cy: Cand[] = [{ at: 0, box: null }, { at: H / 2, box: null }, { at: H, box: null }];
  for (const o of others) {
    cx.push({ at: o.x, box: o }, { at: o.x + o.w / 2, box: o }, { at: o.x + o.w, box: o });
    cy.push({ at: o.y, box: o }, { at: o.y + o.h / 2, box: o }, { at: o.y + o.h, box: o });
  }
  const best = (lines: number[], cands: Cand[]) => {
    let d = Infinity;
    for (const l of lines) for (const c of cands) {
      const v = c.at - l;
      if (Math.abs(v) < Math.abs(d)) d = v;
    }
    return Math.abs(d) <= tol ? d : 0;
  };
  const dx = best(mx, cx);
  const dy = best(my, cy);
  const snapped: Box = { x: moving.x + dx, y: moving.y + dy, w: moving.w, h: moving.h };
  const guides: Guide[] = [];
  const eps = 0.01;
  if (dx || cx.some((c) => mx.some((l) => Math.abs(c.at - l) < eps))) {
    const lines = [snapped.x, snapped.x + snapped.w / 2, snapped.x + snapped.w];
    for (const c of cx) {
      if (!lines.some((l) => Math.abs(c.at - l) < eps)) continue;
      const from = c.box ? Math.min(c.box.y, snapped.y) : 0;
      const to = c.box ? Math.max(c.box.y + c.box.h, snapped.y + snapped.h) : H;
      guides.push({ axis: 'x', at: c.at, from, to });
    }
  }
  if (dy || cy.some((c) => my.some((l) => Math.abs(c.at - l) < eps))) {
    const lines = [snapped.y, snapped.y + snapped.h / 2, snapped.y + snapped.h];
    for (const c of cy) {
      if (!lines.some((l) => Math.abs(c.at - l) < eps)) continue;
      const from = c.box ? Math.min(c.box.x, snapped.x) : 0;
      const to = c.box ? Math.max(c.box.x + c.box.w, snapped.x + snapped.w) : W;
      guides.push({ axis: 'y', at: c.at, from, to });
    }
  }
  return { dx, dy, guides: dedupeGuides(guides) };
}

function dedupeGuides(gs: Guide[]): Guide[] {
  const out: Guide[] = [];
  for (const g of gs) {
    const same = out.find((o) => o.axis === g.axis && Math.abs(o.at - g.at) < 0.01);
    if (same) {
      same.from = Math.min(same.from, g.from);
      same.to = Math.max(same.to, g.to);
    } else out.push({ ...g });
  }
  return out;
}

/** Rotation snap: Shift-style hard steps, otherwise a soft pull to 45°s. */
export function snapAngle(deg: number, hardStep = 0): number {
  let v = ((((deg + 180) % 360) + 360) % 360) - 180;
  if (hardStep) v = Math.round(v / hardStep) * hardStep;
  else {
    const near = Math.round(v / 45) * 45;
    v = Math.abs(near - v) < 4 ? near : Math.round(v);
  }
  if (v === -180) v = 180;
  return v === 0 ? 0 : v;
}

/* -------------------------------- resizing ------------------------------ */

const HANDLE_SIGN: Record<Handle, [number, number]> = {
  nw: [-1, -1], n: [0, -1], ne: [1, -1], e: [1, 0], se: [1, 1], s: [0, 1], sw: [-1, 1], w: [-1, 0],
};
export const isCorner = (h: Handle) => h.length === 2;

/**
 * Resize a (possibly rotated) box by dragging one handle by (dx, dy) world
 * units. The opposite edge/corner stays put on screen; corners keep the
 * aspect ratio when keepAspect is set; fromCenter grows both sides.
 */
export function resizeBox(
  b0: Box,
  deg: number,
  handle: Handle,
  dx: number,
  dy: number,
  opts: { keepAspect?: boolean; fromCenter?: boolean; min?: number } = {},
): Box {
  const [sx, sy] = HANDLE_SIGN[handle];
  const min = opts.min ?? 4;
  const l = rot({ x: dx, y: dy }, -deg);
  const k = opts.fromCenter ? 2 : 1;
  let w = sx ? b0.w + sx * l.x * k : b0.w;
  let h = sy ? b0.h + sy * l.y * k : b0.h;
  if (opts.keepAspect && sx && sy && b0.w > 0 && b0.h > 0) {
    const s1 = w / b0.w, s2 = h / b0.h;
    const s = Math.abs(s1 - 1) > Math.abs(s2 - 1) ? s1 : s2;
    w = b0.w * s;
    h = b0.h * s;
  }
  if (opts.keepAspect && sx && sy) {
    const s = Math.max(min / Math.max(1e-6, b0.w), min / Math.max(1e-6, b0.h), w / b0.w);
    w = b0.w * s;
    h = b0.h * s;
  } else {
    w = Math.max(min, w);
    h = Math.max(min, h);
  }
  const c0 = centerOf(b0);
  const shiftL = opts.fromCenter ? { x: 0, y: 0 } : { x: (sx * (w - b0.w)) / 2, y: (sy * (h - b0.h)) / 2 };
  const shift = rot(shiftL, deg);
  const c = { x: c0.x + shift.x, y: c0.y + shift.y };
  return { x: c.x - w / 2, y: c.y - h / 2, w, h };
}

const round2 = (v: number) => Math.round(v * 100) / 100;

/** Write a resized box back onto an element. Text scales its type on corner
 *  drags (Canva behaviour) and only changes width on side drags. */
export function applyResize(el0: FreeElement, b: Box, handle: Handle): FreeElement {
  if (el0.kind === 'text') {
    if (isCorner(handle)) {
      const s = b.w / Math.max(1e-6, el0.w);
      return { ...el0, x: round2(b.x), y: round2(b.y), w: round2(b.w), h: round2(b.h), size: Math.max(4, round2((el0.size ?? 16) * s)) };
    }
    return { ...el0, x: round2(b.x), y: round2(b.y), w: round2(b.w) };
  }
  return { ...el0, x: round2(b.x), y: round2(b.y), w: round2(b.w), h: round2(b.h) };
}

/**
 * Scale several elements from one selection box to another (uniform scale
 * from multi-select corner handles). Text sizes and stroke widths follow.
 */
export function scaleElements(els0: FreeElement[], from: Box, to: Box): FreeElement[] {
  const sx = to.w / Math.max(1e-6, from.w);
  const sy = to.h / Math.max(1e-6, from.h);
  const s = Math.sqrt(Math.abs(sx * sy));
  return els0.map((el) => {
    const w = el.w * sx;
    const h = el.h * sy;
    const c = { x: el.x + el.w / 2, y: el.y + el.h / 2 };
    const nc = { x: to.x + (c.x - from.x) * sx, y: to.y + (c.y - from.y) * sy };
    return {
      ...el,
      x: round2(nc.x - w / 2), y: round2(nc.y - h / 2), w: round2(w), h: round2(h),
      ...(el.kind === 'text' ? { size: Math.max(4, round2((el.size ?? 16) * s)) } : {}),
      ...(el.strokeW ? { strokeW: round2(el.strokeW * s) } : {}),
      ...(el.radius ? { radius: round2(el.radius * s) } : {}),
    };
  });
}

/** Rotate several elements by delta degrees around a shared pivot. */
export function rotateElements(els0: FreeElement[], pivot: Pt, delta: number): FreeElement[] {
  return els0.map((el) => {
    const c = { x: el.x + el.w / 2, y: el.y + el.h / 2 };
    const q = rot({ x: c.x - pivot.x, y: c.y - pivot.y }, delta);
    const nc = { x: pivot.x + q.x, y: pivot.y + q.y };
    const r = snapAngle((el.rotate ?? 0) + delta, 0.0001);
    return { ...el, x: round2(nc.x - el.w / 2), y: round2(nc.y - el.h / 2), rotate: r || undefined };
  });
}

/* ------------------------------ list edits ------------------------------ */

export function patchEls(els: FreeElement[], ids: string[], patch: Partial<FreeElement>): FreeElement[] {
  return els.map((e) => (ids.includes(e.id) ? { ...e, ...patch } : e));
}

export function moveEls(els: FreeElement[], ids: string[], dx: number, dy: number): FreeElement[] {
  return els.map((e) => (ids.includes(e.id) && !e.locked ? { ...e, x: round2(e.x + dx), y: round2(e.y + dy) } : e));
}

export function removeEls(els: FreeElement[], ids: string[]): FreeElement[] {
  return els.filter((e) => !ids.includes(e.id));
}

/** Copies on top of the stack, offset a little; groups stay groups. */
export function duplicateEls(els: FreeElement[], ids: string[], offset = 12): { els: FreeElement[]; ids: string[] } {
  const groupMap = new Map<string, string>();
  const copies = els
    .filter((e) => ids.includes(e.id))
    .map((e) => {
      let groupId = e.groupId;
      if (groupId) {
        if (!groupMap.has(groupId)) groupMap.set(groupId, fid('grp'));
        groupId = groupMap.get(groupId);
      }
      return { ...e, id: fid(e.kind === 'text' ? 'txt' : e.kind === 'image' ? 'img' : 'shp'), x: e.x + offset, y: e.y + offset, locked: false, ...(groupId ? { groupId } : {}) };
    });
  return { els: [...els, ...copies], ids: copies.map((c) => c.id) };
}

/** Paste clipboard copies (from any page) on top, offset when they would sit exactly on their source. */
export function pasteEls(els: FreeElement[], clip: FreeElement[]): { els: FreeElement[]; ids: string[] } {
  const onTop = clip.some((c) => els.some((e) => e.x === c.x && e.y === c.y && e.kind === c.kind));
  const res = duplicateEls(clip, clip.map((c) => c.id), onTop ? 12 : 0);
  const copies = res.els.slice(clip.length);
  return { els: [...els, ...copies], ids: res.ids };
}

export type Order = 'forward' | 'backward' | 'front' | 'back';

/** Restack the selection; relative order inside the selection is kept. */
export function reorderEls(els: FreeElement[], ids: string[], op: Order): FreeElement[] {
  const sel = els.filter((e) => ids.includes(e.id));
  const rest = els.filter((e) => !ids.includes(e.id));
  if (!sel.length || !rest.length) return els;
  if (op === 'front') return [...rest, ...sel];
  if (op === 'back') return [...sel, ...rest];
  const out = [...els];
  if (op === 'forward') {
    for (let i = out.length - 2; i >= 0; i--) {
      if (ids.includes(out[i].id) && !ids.includes(out[i + 1].id)) [out[i], out[i + 1]] = [out[i + 1], out[i]];
    }
  } else {
    for (let i = 1; i < out.length; i++) {
      if (ids.includes(out[i].id) && !ids.includes(out[i - 1].id)) [out[i], out[i - 1]] = [out[i - 1], out[i]];
    }
  }
  return out;
}

/** Move one layer to a new stack index (layers panel drag / arrows). */
export function moveLayerTo(els: FreeElement[], id: string, index: number): FreeElement[] {
  const from = els.findIndex((e) => e.id === id);
  if (from < 0) return els;
  const out = [...els];
  const [x] = out.splice(from, 1);
  out.splice(Math.max(0, Math.min(out.length, index)), 0, x);
  return out;
}

export function groupEls(els: FreeElement[], ids: string[]): FreeElement[] {
  if (ids.length < 2) return els;
  const g = fid('grp');
  // Keep the group contiguous in the stack, at the topmost member's height.
  const top = Math.max(...ids.map((id) => els.findIndex((e) => e.id === id)));
  const members = els.filter((e) => ids.includes(e.id)).map((e) => ({ ...e, groupId: g }));
  const below = els.slice(0, top + 1).filter((e) => !ids.includes(e.id));
  const above = els.slice(top + 1).filter((e) => !ids.includes(e.id));
  return [...below, ...members, ...above];
}

export function ungroupEls(els: FreeElement[], ids: string[]): FreeElement[] {
  return els.map((e) => {
    if (!ids.includes(e.id) || !e.groupId) return e;
    const { groupId: _g, ...rest } = e;
    void _g;
    return rest;
  });
}

export type AlignMode = 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom';

/**
 * Align the selection. One unit (element or group) aligns to the canvas;
 * several align to their shared bounds, each group moving as one.
 */
export function alignEls(els: FreeElement[], ids: string[], mode: AlignMode, W: number, H: number, hOf: Sizer = modelH): FreeElement[] {
  const units = unitsOf(els, ids);
  if (!units.length) return els;
  const ref = units.length === 1 ? { x: 0, y: 0, w: W, h: H } : selectionBounds(els, ids, hOf)!;
  let out = els;
  for (const u of units) {
    const b = selectionBounds(els, u, hOf);
    if (!b) continue;
    let dx = 0, dy = 0;
    if (mode === 'left') dx = ref.x - b.x;
    if (mode === 'hcenter') dx = ref.x + ref.w / 2 - (b.x + b.w / 2);
    if (mode === 'right') dx = ref.x + ref.w - (b.x + b.w);
    if (mode === 'top') dy = ref.y - b.y;
    if (mode === 'vcenter') dy = ref.y + ref.h / 2 - (b.y + b.h / 2);
    if (mode === 'bottom') dy = ref.y + ref.h - (b.y + b.h);
    out = moveEls(out, u, dx, dy);
  }
  return out;
}

/** Even gaps between 3+ units along one axis (outer units stay put). */
export function distributeEls(els: FreeElement[], ids: string[], axis: 'x' | 'y', hOf: Sizer = modelH): FreeElement[] {
  const units = unitsOf(els, ids)
    .map((u) => ({ u, b: selectionBounds(els, u, hOf)! }))
    .filter((v) => !!v.b);
  if (units.length < 3) return els;
  const pos = (b: Box) => (axis === 'x' ? b.x : b.y);
  const len = (b: Box) => (axis === 'x' ? b.w : b.h);
  units.sort((a, b) => pos(a.b) - pos(b.b));
  const first = units[0].b, last = units[units.length - 1].b;
  const span = pos(last) + len(last) - pos(first);
  const used = units.reduce((n, v) => n + len(v.b), 0);
  const gap = (span - used) / (units.length - 1);
  let cursor = pos(first);
  let out = els;
  for (const v of units) {
    const d = cursor - pos(v.b);
    out = axis === 'x' ? moveEls(out, v.u, d, 0) : moveEls(out, v.u, 0, d);
    cursor += len(v.b) + gap;
  }
  return out;
}

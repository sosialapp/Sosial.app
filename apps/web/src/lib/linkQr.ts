import { toQR } from 'toqr';
import type { LinkBlock } from '@/lib/linkPage';
import { socialOf } from '@/lib/linkUrls';

/**
 * The QR wheel (top-right corner of a link page): a QR code in a circle, the
 * ring around it split into one slice per link the owner picked, like a
 * click wheel. Tapping a slice (or dragging round the ring) shows that
 * link's code in the middle. Nothing picked = one slice, the page itself.
 *
 *   page.profile.qr       ['page' | block id, …]  at most QR_MAX
 *   page.profile.qrLook   colours (one for all, or per link), caption, centre logo, page slice (QrLook)
 *
 * Pure: the editor, the public page, the phone (src/utils/linkQr) and the tests.
 */

export const QR_MAX = 6;
/** The page itself, as a slice. */
export const QR_PAGE = 'page';

/** Blocks that can be a slice: ones that go to a single web address, and maps (their place on Google Maps). */
export const QR_KINDS = new Set<LinkBlock['kind']>(['link', 'product', 'social', 'embed', 'map']);

/** The address a block's slice opens: its link, or for a map its place on Google Maps (the app on phones). */
export function qrUrlOf(b: Pick<LinkBlock, 'kind' | 'url' | 'data'>): string | null {
  if (b.kind === 'map') {
    const place = typeof b.data?.place === 'string' ? b.data.place.trim() : '';
    return place ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}` : null;
  }
  return b.url || null;
}

export interface QrItem {
  id: string;
  label: string;
  url: string;
  /** A social brand for the slice's icon ("instagram"), else null. */
  brand: string | null;
  /** A map block's place: the slice wears a pin. */
  map?: true;
}

/** Keeps known slices only: 'page' or a block id, once each, at most QR_MAX. */
export function cleanQr(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  for (const v of raw) {
    if (typeof v !== 'string' || out.includes(v)) continue;
    if (v !== QR_PAGE && !/^[0-9a-f-]{36}$/i.test(v)) continue;
    out.push(v);
    if (out.length >= QR_MAX) break;
  }
  return out.length ? out : undefined;
}

/** A short name for a slice (the ring has little room). */
export function sliceLabel(text: string, max = 12): string {
  const t = text.trim().replace(/\s+/g, ' ');
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

/**
 * How the wheel looks (page.profile.qrLook). Every field is optional and its
 * absence is the default, so pages that never touched it look as before.
 */
export interface QrLook {
  /** The chosen slice's colour: the page accent (absent), each link's brand colour, or a fixed #rrggbb. */
  color?: 'brand' | string;
  /** A colour of the owner's own for single slices, by slice id ('page' or a block id): #rrggbb, over `color`. */
  colors?: Record<string, string>;
  /** Paint the code's dots in that colour too (darkened until it scans on white). */
  dots?: true;
  /** Where the link's name and address sit: under the wheel (absent), above it, or hidden. */
  caption?: 'top' | 'off';
  /** One line shown instead of the link's name, e.g. "Scan to chat". */
  text?: string;
  /** The link's icon in the middle of the code. */
  logo?: true;
  /** The page's own link off the wheel (it is on by default, first). */
  page?: false;
  /** The wheel's outline: a ring (absent), or a shape with a corner per link (qrShape). */
  shape?: 'polygon';
}

export const QR_TEXT_MAX = 40;
const HEX = /^#[0-9a-f]{6}$/i;

/** Keeps known QrLook fields only; undefined when nothing is set. */
export function cleanQrLook(raw: unknown): QrLook | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const out: QrLook = {};
  if (r.color === 'brand' || (typeof r.color === 'string' && HEX.test(r.color))) out.color = (r.color as string).toLowerCase() === 'brand' ? 'brand' : (r.color as string).toUpperCase();
  const colors = cleanQrColors(r.colors);
  if (colors) out.colors = colors;
  if (r.dots === true) out.dots = true;
  if (r.caption === 'top' || r.caption === 'off') out.caption = r.caption;
  if (typeof r.text === 'string') {
    // eslint-disable-next-line no-control-regex
    const t = r.text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, QR_TEXT_MAX).trim();
    if (t) out.text = t;
  }
  if (r.logo === true) out.logo = true;
  if (r.page === false) out.page = false;
  if (r.shape === 'polygon') out.shape = 'polygon';
  return Object.keys(out).length ? out : undefined;
}

/** Per-slice colours: known slice ids ('page' or a block id) with a #rrggbb each, a few more than QR_MAX kept so swaps don't lose them. */
function cleanQrColors(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  let n = 0;
  for (const [id, c] of Object.entries(raw as Record<string, unknown>)) {
    if (id !== QR_PAGE && !/^[0-9a-f-]{36}$/i.test(id)) continue;
    if (typeof c !== 'string' || !HEX.test(c)) continue;
    out[id] = c.toUpperCase();
    if (++n >= QR_MAX * 2) break;
  }
  return n ? out : undefined;
}

/**
 * The slice ids in wheel order: the picked ones, with the page first unless
 * the owner turned it off (or already placed it somewhere), at most QR_MAX.
 */
export function qrOrder(picked: string[] | undefined, look: QrLook | undefined): string[] {
  const ids = (picked ?? []).filter((id) => id !== QR_PAGE || look?.page !== false);
  if (look?.page !== false && !ids.includes(QR_PAGE)) ids.unshift(QR_PAGE);
  return ids.slice(0, QR_MAX);
}

/** The slices to draw, in qrOrder, skipping links that are gone or hidden. Empty when there is nothing to show. */
export function qrItems(picked: string[] | undefined, blocks: LinkBlock[], pageUrl: string, pageLabel = 'My page', look?: QrLook): QrItem[] {
  const out: QrItem[] = [];
  for (const id of qrOrder(picked, look)) {
    if (id === QR_PAGE) {
      out.push({ id, label: pageLabel, url: pageUrl, brand: null });
      continue;
    }
    const b = blocks.find((x) => x.id === id);
    const url = b ? qrUrlOf(b) : null;
    if (!b || !QR_KINDS.has(b.kind) || !url || b.visible === false) continue;
    if (b.kind === 'map') {
      out.push({ id, label: b.title?.trim() || 'Location', url, brand: null, map: true });
      continue;
    }
    const brand = socialOf(url);
    const label = b.title?.trim() || (brand ? BRAND_LABEL[brand] ?? brand.charAt(0).toUpperCase() + brand.slice(1) : hostOf(url));
    out.push({ id, label, url, brand: brand ?? null });
  }
  return out;
}

/** WCAG contrast ratio of two #rrggbb colours (1 when either isn't one). */
function contrastOf(a: string, b: string): number {
  const lum = (h: string) => {
    if (!HEX.test(h)) return null;
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = parseInt(h.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [la, lb] = [lum(a), lum(b)];
  if (la === null || lb === null) return 1;
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** A colour darkened step by step until it reads on white at `min`:1 (QR scanners want strong contrast). */
export function inkOnWhite(hex: string, min = 3.6): string {
  if (!HEX.test(hex)) return QR_INK;
  let [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  let out = hex.toUpperCase();
  for (let i = 0; i < 24 && contrastOf(out, '#FFFFFF') < min; i++) {
    [r, g, b] = [r, g, b].map((c) => Math.round(c * 0.88));
    out = `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
  }
  return out;
}

/** The code's usual ink. */
export const QR_INK = '#22201B';

/**
 * The colours for one slice: `fill` the chosen slice's highlight, `ink` its
 * icon on that highlight, `code` the QR dots. `brandHex` is the slice's brand
 * colour (null for plain links and the page), `accent`/`accentFg` the page's.
 * `id` is the slice's id: a colour set for that slice alone wins.
 */
export function qrPaint(look: QrLook | undefined, brandHex: string | null, accent: string, accentFg: string, id?: string): { fill: string; ink: string; code: string } {
  const mine = id ? look?.colors?.[id] : undefined;
  const own = mine && HEX.test(mine) ? mine : look?.color === 'brand' ? brandHex : look?.color && HEX.test(look.color) ? look.color : null;
  const fill = own ?? accent;
  const ink = own ? (contrastOf(fill, '#FFFFFF') >= contrastOf(fill, '#17150F') ? '#FFFFFF' : '#17150F') : accentFg;
  const code = look?.dots ? inkOnWhite(fill) : QR_INK;
  return { fill, ink, code };
}

const BRAND_LABEL: Record<string, string> = { tiktok: 'TikTok', youtube: 'YouTube', linkedin: 'LinkedIn', x: 'X', whatsapp: 'WhatsApp', email: 'Email' };

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/**
 * Where slice i of n sits, in degrees clockwise from 12 o'clock: its centre,
 * start and end. One slice is the whole ring; two sit left and right (the
 * way two buttons read); more start at the top, like a click wheel's Menu.
 */
export function sliceAngles(i: number, n: number): { mid: number; start: number; end: number } {
  const span = 360 / Math.max(1, n);
  const first = n === 2 ? 270 : 0;
  const mid = (first + i * span) % 360;
  return { mid, start: mid - span / 2, end: mid + span / 2 };
}

/** Which slice a point on the wheel falls in (dx, dy from the centre, y down). */
export function sliceAt(dx: number, dy: number, n: number): number {
  if (n <= 1) return 0;
  const deg = ((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360;
  const span = 360 / n;
  const first = n === 2 ? 270 : 0;
  return Math.floor((((deg - first + span / 2) % 360) + 360) % 360 / span) % n;
}

/** A point on a circle, angle clockwise from 12 o'clock. */
export function polar(cx: number, cy: number, r: number, deg: number): [number, number] {
  const a = ((deg - 90) * Math.PI) / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}

/**
 * The wheel's outline (QrLook.shape). A ring by default; 'polygon' gives the
 * links a shape with one corner each: 4 a square, 5 a pentagon, 6 a
 * hexagon. Up to 3 links stay a ring: a triangle round the code would have
 * to be far wider than the card, or the code far smaller.
 *
 * A polygon is that shape all through: the white middle, the slices' inner
 * edge and the outline, one inside the other, the middle just big enough
 * for the code (qrSide wide, centred). Slices sit on the corners, split by
 * lines from the middle through each side's midpoint. Odd counts point up,
 * even ones sit flat (a square, not a diamond). All in the wheel's own
 * units: centre (c, c), ring radii rIn < rOut; `vb` is the box to show (a
 * pentagon is wider than it is tall).
 */
export interface QrShape {
  polygon: boolean;
  /** The viewBox to draw in: x, y, width, height. */
  vb: [number, number, number, number];
  /** Slice i's angles (degrees clockwise from 12): its centre, start and end. */
  angles: (i: number) => { mid: number; start: number; end: number };
  /** Which slice a point falls in (dx, dy from the centre, y down). */
  at: (dx: number, dy: number) => number;
  /** A point in the middle (inside the slices' inner edge), where a touch picks nothing. */
  inside: (dx: number, dy: number) => boolean;
  /** Slice i's outline. */
  path: (i: number) => string;
  /** The highlight: slice 0's outline drawn at 12 o'clock, to be turned by angles(i).mid about the centre. */
  cursor: string;
  /** The white middle the code sits on: a polygon's outline, or null for the ring's circle. */
  disc: string | null;
  /** Where the code's centre sits, from the wheel's centre: a pentagon holds it a little low, where it is wide. */
  qr: [number, number];
  /** How far from the centre a slice's icon sits. */
  iconR: number;
  /** The farthest any slice reaches from the centre. */
  reach: number;
}

type Pt = [number, number];

export function qrShape(n: number, look: QrLook | undefined, c: number, rIn: number, rOut: number, gap = 1.8, qrSide = 118): QrShape {
  if (look?.shape !== 'polygon' || n < 4) {
    const g = n > 1 ? gap : 0;
    return {
      polygon: false,
      vb: [0, 0, c * 2, c * 2],
      angles: (i) => sliceAngles(i, n),
      at: (dx, dy) => sliceAt(dx, dy, n),
      inside: (dx, dy) => Math.hypot(dx, dy) < rIn - 4,
      path: (i) => {
        const a = sliceAngles(i, n);
        return slicePath(c, c, rIn, rOut, a.start, a.end, g);
      },
      cursor: n > 1 ? slicePath(c, c, rIn, rOut, -180 / n, 180 / n, gap) : slicePath(c, c, rIn, rOut, 0, 360, 0),
      disc: null,
      qr: [0, 0],
      iconR: (rIn + rOut) / 2,
      reach: rOut,
    };
  }
  const span = 360 / n;
  const turn = n % 2 ? 0 : span / 2;
  const cos = Math.cos((Math.PI / 180) * (span / 2));
  // Each side's outward direction (a corner sits between two of them).
  const normals: Pt[] = Array.from({ length: n }, (_, i) => polar(0, 0, 1, turn + span / 2 + i * span));
  // The middle: as small as still holds the code's square (and a little air round it).
  const h = qrSide / 2;
  const corners: Pt[] = [[-h, -h], [h, -h], [h, h], [-h, h]];
  // How far out the code reaches toward each side with its centre moved down by qy.
  const need = (qy: number) => Math.max(...normals.map(([nx, ny]) => qy * ny + Math.max(...corners.map(([x, y]) => x * nx + y * ny))));
  // Odd shapes point up, so they are wider low down: slide the code to where the middle can be smallest.
  let qy = 0;
  if (n % 2) for (let t = 0; t <= 40; t += 0.5) if (need(t) < need(qy) - 1e-9) qy = t;
  const aDisc = need(qy) + 9;
  const aIn = aDisc + 6; // the gap between the white and the slices
  // The band: each corner about as thick as the ring is.
  const aOut = aIn + (rOut - rIn + 6) * cos;
  const round = (a: number) => Math.min(16, (a / cos) * 0.14);
  const angles = (i: number) => {
    const mid = (turn + i * span) % 360;
    return { mid, start: mid - span / 2, end: mid + span / 2 };
  };
  const fx = (p: Pt) => `${+p[0].toFixed(2)} ${+p[1].toFixed(2)}`;
  const toward = (from: Pt, to: Pt, by: number): Pt => {
    const len = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
    return [to[0] + ((from[0] - to[0]) / len) * by, to[1] + ((from[1] - to[1]) / len) * by];
  };
  // A side's midpoint (apothem a, on the line at angle deg), moved along the side toward a corner.
  const side = (a: number, deg: number, dir: 1 | -1, off: number): Pt => {
    const [x, y] = polar(c, c, a, deg);
    const [tx, ty] = polar(0, 0, 1, deg + dir * 90);
    return [x + tx * off, y + ty * off];
  };
  const g = (gap * Math.PI * rIn) / 180 / 2; // the ring's gap, as a half width
  // One slice around the corner at angle `mid`: outer edge out to the corner and back, inner edge back.
  const pathAt = (mid: number) => {
    const s = mid - span / 2;
    const e = mid + span / 2;
    const vo = polar(c, c, aOut / cos, mid);
    const vi = polar(c, c, aIn / cos, mid);
    const ai = side(aIn, s, 1, g);
    const bo = side(aOut, s, 1, g);
    const d = side(aOut, e, -1, g);
    const fi = side(aIn, e, -1, g);
    const ro = round(aOut);
    const ri = round(aIn) * 0.7;
    return `M${fx(ai)}L${fx(bo)}L${fx(toward(bo, vo, ro))}Q${fx(vo)} ${fx(toward(d, vo, ro))}L${fx(d)}L${fx(fi)}L${fx(toward(fi, vi, ri))}Q${fx(vi)} ${fx(toward(ai, vi, ri))}Z`;
  };
  // The white middle: the same shape, corners rounded.
  const disc = (() => {
    const vs = Array.from({ length: n }, (_, i) => polar(c, c, aDisc / cos, angles(i).mid));
    const r = round(aDisc);
    let d = '';
    vs.forEach((v, i) => {
      const prev = vs[(i + n - 1) % n];
      const next = vs[(i + 1) % n];
      d += `${i ? 'L' : 'M'}${fx(toward(prev, v, r))}Q${fx(v)} ${fx(toward(next, v, r))}`;
    });
    return `${d}Z`;
  })();
  const R = aOut / cos;
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < n; i++) {
    const [x, y] = polar(c, c, R, angles(i).mid);
    xs.push(x);
    ys.push(y);
  }
  const pad = 2;
  const x0 = Math.min(...xs) - pad;
  const y0 = Math.min(...ys) - pad;
  return {
    polygon: true,
    vb: [x0, y0, Math.max(...xs) + pad - x0, Math.max(...ys) + pad - y0],
    angles,
    at: (dx, dy) => {
      const deg = ((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360;
      return Math.floor(((((deg - turn + span / 2) % 360) + 360) % 360) / span) % n;
    },
    inside: (dx, dy) => normals.every(([nx, ny]) => dx * nx + dy * ny < aIn - 4),
    path: (i) => pathAt(angles(i).mid),
    cursor: pathAt(0),
    disc,
    qr: [0, +qy.toFixed(2)],
    iconR: (aIn / cos + R - round(aOut)) / 2,
    reach: R,
  };
}

/** An SVG path for a ring slice between radii r1 < r2, with a small gap at each end (degrees). */
export function slicePath(cx: number, cy: number, r1: number, r2: number, start: number, end: number, gap = 1.6): string {
  if (end - start >= 359.9) {
    // The whole ring: two half arcs each way, the inner one cut out.
    const [ax, ay] = polar(cx, cy, r2, 0);
    const [bx, by] = polar(cx, cy, r2, 180);
    const [cx1, cy1] = polar(cx, cy, r1, 0);
    const [dx1, dy1] = polar(cx, cy, r1, 180);
    return `M${ax} ${ay}A${r2} ${r2} 0 1 1 ${bx} ${by}A${r2} ${r2} 0 1 1 ${ax} ${ay}ZM${cx1} ${cy1}A${r1} ${r1} 0 1 0 ${dx1} ${dy1}A${r1} ${r1} 0 1 0 ${cx1} ${cy1}Z`;
  }
  const s = start + gap / 2;
  const e = end - gap / 2;
  const large = e - s > 180 ? 1 : 0;
  const [x1, y1] = polar(cx, cy, r2, s);
  const [x2, y2] = polar(cx, cy, r2, e);
  const [x3, y3] = polar(cx, cy, r1, e);
  const [x4, y4] = polar(cx, cy, r1, s);
  return `M${x1} ${y1}A${r2} ${r2} 0 ${large} 1 ${x2} ${y2}L${x3} ${y3}A${r1} ${r1} 0 ${large} 0 ${x4} ${y4}Z`;
}

/** The QR code's dark modules as one SVG path in a size×size box (no quiet zone), and its module count. */
export function qrPath(text: string): { d: string; n: number } {
  const m = toQR(text);
  const n = Math.round(Math.sqrt(m.length));
  let d = '';
  for (let y = 0; y < n; y++) {
    let x = 0;
    while (x < n) {
      if (!m[y * n + x]) {
        x++;
        continue;
      }
      let run = 1;
      while (x + run < n && m[y * n + x + run]) run++;
      d += `M${x} ${y}h${run}v1h-${run}z`;
      x += run;
    }
  }
  return { d, n };
}

/** A rounded rectangle as an SVG subpath. */
function roundRect(x: number, y: number, w: number, h: number, r: number): string {
  const q = Math.min(r, w / 2, h / 2);
  return `M${x + q} ${y}h${w - 2 * q}a${q} ${q} 0 0 1 ${q} ${q}v${h - 2 * q}a${q} ${q} 0 0 1 ${-q} ${q}h${-(w - 2 * q)}a${q} ${q} 0 0 1 ${-q} ${-q}v${-(h - 2 * q)}a${q} ${q} 0 0 1 ${q} ${-q}z`;
}

/**
 * The QR code drawn soft: each module a small rounded square with air
 * around it, and the three corner eyes as rounded rings with a rounded
 * centre. Same code, lighter to look at. Fill with fill-rule evenodd
 * (the eyes' holes). Returns the path in an n×n box and n.
 */
export function qrSoftPath(text: string): { d: string; n: number } {
  const l = qrSoftLayers(text);
  return { d: l.eyes + l.rings.join(''), n: l.n };
}

/**
 * The soft code in layers, for the change animation: the three eyes, then
 * the dots in rings by distance from the middle (rings[0] is the centre),
 * so a new code can ripple in from the middle outwards.
 */
export function qrSoftLayers(text: string, count = 7, logo = false): { eyes: string; rings: string[]; n: number; hole: number } {
  // A centre logo covers modules: the highest error correction (H, ~30%) reads through it.
  const m = logo ? toQR(text, 2 as Parameters<typeof toQR>[1]) : toQR(text);
  const n = Math.round(Math.sqrt(m.length));
  // The logo's clear square, in modules (about a fifth of the side, odd so it centres).
  const hole = logo ? Math.max(5, Math.round(n * 0.22) | 1) : 0;
  const h0 = (n - hole) / 2;
  const inHole = (x: number, y: number) => hole > 0 && x >= h0 && x < h0 + hole && y >= h0 && y < h0 + hole;
  const corners: [number, number][] = [[0, 0], [n - 7, 0], [0, n - 7]];
  const inEye = (x: number, y: number) => corners.some(([ex, ey]) => x >= ex && x < ex + 7 && y >= ey && y < ey + 7);
  let eyes = '';
  for (const [ex, ey] of corners) {
    eyes += roundRect(ex, ey, 7, 7, 2.2) + roundRect(ex + 1, ey + 1, 5, 5, 1.5) + roundRect(ex + 2, ey + 2, 3, 3, 1);
  }
  const rings: string[] = Array.from({ length: count }, () => '');
  const mid = (n - 1) / 2;
  const far = Math.hypot(mid, mid) + 0.001;
  const s = 0.84;
  const o = (1 - s) / 2;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if (!m[y * n + x] || inEye(x, y) || inHole(x, y)) continue;
      const r = Math.min(count - 1, Math.floor((Math.hypot(x - mid, y - mid) / far) * count));
      rings[r] += roundRect(x + o, y + o, s, s, s * 0.36);
    }
  }
  return { eyes, rings, n, hole };
}

'use client';

import { useEffect, useRef } from 'react';
import { bgCss } from '@/lib/linkPage';
import { lowPower, scrollBusy } from '@/components/linkTilt';

/**
 * The pixel scene wallpaper: a small logical canvas (roughly Flappy Bird's
 * resolution) scaled up with nearest-neighbour, so every edge stays crisp.
 *
 * A cat runs across an endless green field; clouds drift, flowers and a bin
 * roll past, and the scene loops through morning and night. The page's two
 * colours drive the sky and the field, and the night palette is derived from
 * them. It does not follow the gyro.
 */

const CLOUD = [
  '....#####.......',
  '..#########.....',
  '.###########....',
  '################',
  '################',
  '..ssssssssssss..',
];

const FLOWER = [
  '..p..',
  '.ppp.',
  'ppypp',
  '.ppp.',
  '..p..',
  '..g..',
  '..g..',
];

const BIN = [
  '..hhhhh..',
  '.lllllll.',
  'lllllllll',
  '.ddddddd.',
  '..bbbbb..',
  '..bdbdb..',
  '..bdbdb..',
  '..bdbdb..',
  '..bbbbb..',
  '...bbb...',
];

// A little orange cat, side on and facing right. Four run frames share the
// body; only the legs move.
const CAT_BODY = [
  '....................',
  '...............##...',
  '..............####..',
  '..##..........#####.',
  '.####........######.',
  '.#w##.......###d###.',
  '.####.......######w.',
  '.#################w.',
  '.#################..',
  '..###############...',
];
const CAT_LEGS = [
  ['..####..####..####..', '..####..####..####..', '.####...####...####.', '##......##......##..'],
  ['..####..####..####..', '.####..####..####...', '####...####...####..', '##.....##......##...'],
  ['..####..####..####..', '..####..####..####..', '.####...####...####.', '##......##......##..'],
  ['..####..####..####..', '...####..####..####.', '..####...####...####', '.###......##.....##.'],
];
const CAT = CAT_LEGS.map((legs) => [...CAT_BODY, ...legs]);

const STARS = Array.from({ length: 46 }, (_, i) => {
  const r = (n: number) => {
    const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return x - Math.floor(x);
  };
  return { x: r(i + 1), y: r(i + 41) * 0.66, big: i % 9 === 0, tw: r(i + 83) * 6.28 };
});

const sky = '#8FC8F2';

const base = (h: string) => (h.startsWith('#') ? h.slice(0, 7) : sky);
const rgb = (h: string): [number, number, number] => {
  const m = /^#?([0-9a-f]{6})/i.exec(h);
  if (!m) return [0, 0, 0];
  return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)) as [number, number, number];
};
const hex = (c: number[]) => `#${c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;
const mix = (a: string, b: string, t: number) => {
  const A = rgb(base(a));
  const B = rgb(base(b));
  return hex(A.map((v, i) => v + (B[i] - v) * t));
};
const shade = (c: string, amount: number) => (amount < 0 ? mix(c, '#000000', -amount) : mix(c, '#FFFFFF', amount));

/** 1 in full day, 0 at night; dusk and dawn ease between them. */
function dayAmount(phase: number): number {
  if (phase < 0.48) return 1;
  if (phase < 0.58) {
    const k = (phase - 0.48) / 0.1;
    return 1 - k * k * (3 - 2 * k);
  }
  if (phase < 0.9) return 0;
  const k = (phase - 0.9) / 0.1;
  return k * k * (3 - 2 * k);
}

function palette(day: number, c1: string, c2: string) {
  const one = 1 - day;
  return {
    skyTop: mix(shade(c1, -0.14), '#0B1834', one * 0.72),
    skyMid: mix(c1, '#1B2D55', one * 0.7),
    skyLow: mix(mix(c1, '#FFFFFF', 0.52), '#3B5285', one * 0.65),
    cloud: mix('#FFFFFF', mix(c1, '#C8D4FF', 0.6), one),
    cloudShade: mix(mix(c1, '#FFFFFF', 0.5), mix(c1, '#1A2440', 0.72), one),
    sun: '#FFE7A0',
    moon: '#F4F1DC',
    star: '#EDF2FF',
    hillFar: mix(shade(c2, -0.22), shade(c2, -0.72), one),
    hillNear: mix(shade(c2, -0.38), shade(c2, -0.82), one),
    cityFar: mix(shade(c1, -0.34), mix(c1, '#0B1524', 0.8), one),
    cityNear: mix(shade(c1, -0.48), mix(c1, '#050B14', 0.88), one),
    cityEdge: mix(shade(c1, -0.22), mix(c1, '#1A2A3A', 0.75), one),
    winOn: mix('#9DBBD4', '#FFD37A', one),
    winOff: mix('#3F5D78', '#1B2432', one),
    ground: mix(c2, shade(c2, -0.68), one * 0.72),
    groundTop: mix(shade(c2, 0.2), shade(c2, -0.52), one),
    groundDark: mix(shade(c2, -0.2), shade(c2, -0.78), one),
    stem: mix('#2F7D3A', c2, 0.25),
    petal: mix('#F7A8C4', '#B884FF', one * 0.6),
    pollen: '#FFE071',
    binBody: mix('#C7CED7', '#7C8491', one),
    binLid: mix('#A3ABB5', '#666E7A', one),
    binDark: mix('#6F7782', '#3C434D', one),
    firefly: '#D8FF7A',
  };
}

/** Draws a string sprite in runs, so each row is a handful of fills. */
function sprite(ctx: CanvasRenderingContext2D, rows: string[], x: number, y: number, scale: number, colors: Record<string, string>) {
  for (let r = 0; r < rows.length; r += 1) {
    const row = rows[r];
    let c = 0;
    while (c < row.length) {
      const ch = row[c];
      let end = c + 1;
      while (end < row.length && row[end] === ch) end += 1;
      const color = colors[ch];
      if (color) {
        ctx.fillStyle = color;
        ctx.fillRect(x + c * scale, y + r * scale, (end - c) * scale, scale);
      }
      c = end;
    }
  }
}

function disc(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, color: string) {
  ctx.fillStyle = color;
  for (let y = -r; y <= r; y += 1) {
    const half = Math.floor(Math.sqrt(Math.max(0, r * r - y * y)));
    ctx.fillRect(cx - half, cy + y, half * 2 + 1, 1);
  }
}

function hill(ctx: CanvasRenderingContext2D, cx: number, baseY: number, r: number, color: string) {
  ctx.fillStyle = color;
  for (let y = 0; y < r; y += 1) {
    const half = Math.floor(Math.sqrt(Math.max(0, r * r - y * y)));
    ctx.fillRect(cx - half, baseY - y, half * 2 + 1, 1);
  }
}

type CityColors = {
  cityFar: string;
  cityNear: string;
  cityEdge: string;
  winOn: string;
  winOff: string;
};

/** A grid of little windows; some stay dark so the towers read as buildings. */
function windows(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, s: number, colors: CityColors, seed: number) {
  const gx = Math.max(2 * s, Math.round(3 * s));
  const gy = Math.max(3 * s, Math.round(4 * s));
  for (let yy = y + 2 * s; yy < y + h - 2 * s; yy += gy) {
    for (let xx = x + 2 * s; xx < x + w - 2 * s; xx += gx) {
      const n = Math.floor(xx / gx) * 7 + Math.floor(yy / gy) * 13 + seed;
      ctx.fillStyle = n % 3 === 0 ? colors.winOff : colors.winOn;
      ctx.fillRect(xx, yy, s, s);
    }
  }
}

function block(ctx: CanvasRenderingContext2D, x: number, baseY: number, w: number, h: number, s: number, colors: CityColors, seed: number) {
  ctx.fillStyle = colors.cityNear;
  ctx.fillRect(x, baseY - h, w, h);
  ctx.fillStyle = colors.cityEdge;
  ctx.fillRect(x, baseY - h, s, h);
  windows(ctx, x, baseY - h, w, h, s, colors, seed);
}

/** The Petronas Twin Towers, with their skybridge. */
function twinTowers(ctx: CanvasRenderingContext2D, cx: number, baseY: number, s: number, H: number, colors: CityColors) {
  const cs = Math.max(1, Math.min(2, s));
  const h = Math.round(H * 0.2);
  const w = Math.round(6 * cs);
  const gap = Math.round(4 * cs);
  for (const side of [-1, 1]) {
    const x = Math.round(cx + side * (gap / 2) - (side < 0 ? w : 0));
    ctx.fillStyle = colors.cityNear;
    ctx.fillRect(x, baseY - h, w, h);
    ctx.fillRect(x + cs, baseY - h - 4 * cs, w - 2 * cs, 4 * cs);
    ctx.fillRect(x + 2 * cs, baseY - h - 8 * cs, w - 4 * cs, 4 * cs);
    ctx.fillStyle = colors.cityEdge;
    ctx.fillRect(x, baseY - h, cs, h);
    ctx.fillRect(x + cs, baseY - h - 4 * cs, cs, 4 * cs);
    ctx.fillStyle = colors.cityNear;
    ctx.fillRect(Math.round(cx + side * (gap / 2)) - Math.round(cs / 2), baseY - h - 17 * cs, cs, 9 * cs);
    windows(ctx, x, baseY - h + 5 * cs, w, h - 8 * cs, s, colors, side + 3);
  }
  // The skybridge joins the two towers about halfway up.
  ctx.fillStyle = colors.cityEdge;
  ctx.fillRect(cx - Math.round(gap / 2), baseY - Math.round(h * 0.52), gap, Math.max(1, cs));
}

/** KL Tower: a slim shaft, a wide observation bulb and an antenna. */
function klTower(ctx: CanvasRenderingContext2D, cx: number, baseY: number, s: number, H: number, colors: CityColors) {
  const cs = Math.max(1, Math.min(2, s));
  const h = Math.round(H * 0.14);
  const w = Math.round(2 * cs);
  ctx.fillStyle = colors.cityNear;
  ctx.fillRect(cx - w / 2, baseY - h, w, h);
  ctx.fillRect(cx - 4 * cs, baseY - h - 7 * cs, 8 * cs, 5 * cs);
  ctx.fillRect(cx - 2 * cs, baseY - h - 9 * cs, 4 * cs, 2 * cs);
  ctx.fillStyle = colors.cityEdge;
  ctx.fillRect(cx - cs, baseY - h - 6 * cs, 2 * cs, 3 * cs);
  ctx.fillStyle = colors.cityNear;
  ctx.fillRect(cx - Math.round(cs / 2), baseY - h - 26 * cs, cs, 17 * cs);
}

/** Merdeka 118: a tall, tapered tower with a long spire. */
function merdeka(ctx: CanvasRenderingContext2D, cx: number, baseY: number, s: number, H: number, colors: CityColors) {
  const cs = Math.max(1, Math.min(2, s));
  const h = Math.round(H * 0.23);
  const w = Math.round(7 * cs);
  ctx.fillStyle = colors.cityNear;
  ctx.fillRect(cx - w / 2, baseY - h, w, h);
  ctx.fillRect(cx - Math.round(w * 0.32), baseY - h - 5 * cs, Math.round(w * 0.64), 5 * cs);
  ctx.fillRect(cx - Math.round(w * 0.16), baseY - h - 9 * cs, Math.round(w * 0.32), 4 * cs);
  ctx.fillStyle = colors.cityEdge;
  ctx.fillRect(cx - Math.round(w / 2), baseY - h, cs, h);
  ctx.fillStyle = colors.cityNear;
  ctx.fillRect(cx - Math.round(cs / 2), baseY - h - 27 * cs, cs, 18 * cs);
  windows(ctx, cx - Math.round(w / 2) + 2 * cs, baseY - h + 6 * cs, w - 4 * cs, h - 10 * cs, s, colors, 9);
}

/** A KL skyline in the back: the Twin Towers, KL Tower and Merdeka 118. */
function city(ctx: CanvasRenderingContext2D, W: number, baseY: number, s: number, H: number, colors: CityColors) {
  const cs = Math.max(1, Math.min(2, s));
  // The far row: low, pale blocks that give the skyline depth.
  for (let i = 0; i < 13; i += 1) {
    const w = Math.round((0.038 + ((i * 7) % 5) * 0.008) * W);
    const x = Math.round((i / 13) * W - w / 2);
    const h = Math.round((7 + ((i * 37) % 16)) * cs);
    ctx.fillStyle = colors.cityFar;
    ctx.fillRect(x, baseY - h, w, h);
    if (i % 2 === 0) {
      ctx.fillStyle = colors.winOff;
      for (let yy = baseY - h + 3 * s; yy < baseY - 2 * s; yy += 4 * s) {
        ctx.fillRect(x + 2 * s, yy, s, s);
      }
    }
  }

  // The near row, with the landmarks among ordinary blocks.
  block(ctx, Math.round(W * 0.02), baseY, Math.round(W * 0.09), Math.round(H * 0.11), s, colors, 4);
  block(ctx, Math.round(W * 0.24), baseY, Math.round(W * 0.1), Math.round(H * 0.14), s, colors, 11);
  block(ctx, Math.round(W * 0.60), baseY, Math.round(W * 0.11), Math.round(H * 0.12), s, colors, 17);
  block(ctx, Math.round(W * 0.88), baseY, Math.round(W * 0.11), Math.round(H * 0.16), s, colors, 23);
  klTower(ctx, Math.round(W * 0.14), baseY, s, H, colors);
  twinTowers(ctx, Math.round(W * 0.41), baseY, s, H, colors);
  merdeka(ctx, Math.round(W * 0.79), baseY, s, H, colors);
}

export default function LinkPixelBackground({
  color,
  color2,
  compact = false,
  speed = 1,
  still = false,
  className = '',
}: {
  color: string;
  color2: string;
  /** Inside the editor's phone frame: fill the frame. */
  compact?: boolean;
  speed?: number;
  /** The page's "move with the phone" is off: draw one frame, no animation. */
  still?: boolean;
  className?: string;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef({ color, color2, speed });
  live.current = { color, color2, speed };

  useEffect(() => {
    const el = wrap.current;
    const cv = canvas.current;
    if (!el || !cv) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;

    let raf = 0;
    let running = false;
    let onScreen = true;
    let W = 170;
    let H = 320;
    let last = 0;
    let start = performance.now();

    const size = () => {
      const cssW = Math.max(1, cv.clientWidth);
      const cssH = Math.max(1, cv.clientHeight);
      W = Math.max(150, Math.min(460, Math.round((320 * cssW) / cssH)));
      H = Math.max(80, Math.round((W * cssH) / cssW));
      if (cv.width !== W || cv.height !== H) {
        cv.width = W;
        cv.height = H;
        ctx.imageSmoothingEnabled = false;
      }
    };

    /** The moment last painted, so a resize repaints that same frame. */
    let shownAt = 0;
    const draw = (now: number) => {
      shownAt = now;
      const t = Math.max(0, ((now - start) / 1000) * Math.max(0.2, live.current.speed));
      const phase = (t / 90) % 1;
      const day = dayAmount(phase);
      const C1 = live.current.color;
      const C2 = live.current.color2;
      const p = palette(day, C1, C2);
      const s = Math.max(1, Math.round(W / 170));
      const horizon = Math.round(H * 0.7);

      ctx.imageSmoothingEnabled = false;

      // Sky in a few flat bands, with a checker row between them.
      const bands = 5;
      const band = horizon / bands;
      const skyColors = [p.skyTop, mix(p.skyTop, p.skyMid, 0.55), p.skyMid, mix(p.skyMid, p.skyLow, 0.55), p.skyLow];
      for (let i = 0; i < bands; i += 1) {
        ctx.fillStyle = skyColors[i];
        ctx.fillRect(0, Math.floor(i * band), W, Math.ceil(band) + 1);
      }
      for (let i = 1; i < bands; i += 1) {
        const y = Math.floor(i * band);
        for (let x = 0; x < W; x += 2) {
          ctx.fillStyle = (x / 2 + i) % 2 ? skyColors[i] : skyColors[i - 1];
          ctx.fillRect(x, y, 1, 1);
          ctx.fillStyle = (x / 2 + i) % 2 ? skyColors[i - 1] : skyColors[i];
          ctx.fillRect(x + 1, y, 1, 1);
        }
      }

      // Stars fade in at night; a few twinkle.
      if (day < 0.92) {
        ctx.fillStyle = p.star;
        for (const st of STARS) {
          const tw = 0.45 + 0.55 * Math.abs(Math.sin(t * 1.7 + st.tw));
          ctx.globalAlpha = (1 - day) * tw;
          const x = Math.round(st.x * W);
          const y = Math.round(st.y * horizon);
          ctx.fillRect(x, y, st.big ? 2 : 1, st.big ? 2 : 1);
        }
        ctx.globalAlpha = 1;
      }

      // Sun by day, moon by night.
      if (day > 0.01) {
        const sx = Math.round(W * 0.79);
        const sy = Math.round(H * 0.14);
        const r = Math.round(9 * s);
        ctx.globalAlpha = day;
        ctx.fillStyle = p.sun;
        for (let a = 0; a < 8; a += 1) {
          const ang = (a * Math.PI) / 4;
          ctx.fillRect(Math.round(sx + Math.cos(ang) * (r + 5 * s)), Math.round(sy + Math.sin(ang) * (r + 5 * s)), s, s);
        }
        disc(ctx, sx, sy, r, p.sun);
        ctx.globalAlpha = 1;
      }
      if (day < 0.99) {
        const mx = Math.round(W * 0.22);
        const my = Math.round(H * 0.12);
        const r = Math.round(7 * s);
        ctx.globalAlpha = 1 - day;
        disc(ctx, mx, my, r, p.moon);
        ctx.fillStyle = p.skyMid;
        disc(ctx, mx + Math.round(3 * s), my - Math.round(2 * s), Math.round(2 * s), mix(p.moon, p.skyMid, 0.55));
        ctx.globalAlpha = 1;
      }

      // Three clouds, each with its own drift.
      const clouds = [
        { x: 0.12, y: 0.12, sc: 1, sp: 2.1 },
        { x: 0.66, y: 0.23, sc: 1.35, sp: 1.4 },
        { x: 0.4, y: 0.06, sc: 0.8, sp: 2.8 },
      ];
      for (const cl of clouds) {
        const width = 16 * s * cl.sc;
        const span = W + width * 2;
        const x = Math.round((((cl.x * W - t * cl.sp * s) % span) + span) % span - width);
        const y = Math.round(cl.y * horizon);
        const scale = Math.max(1, Math.round(s * cl.sc));
        sprite(ctx, CLOUD, x, y, scale, { '#': p.cloud, s: p.cloudShade });
      }

      // A low hill behind the city, then the KL skyline.
      hill(ctx, Math.round(W * 0.1), horizon, Math.round(14 * s), p.hillFar);
      hill(ctx, Math.round(W * 0.92), horizon, Math.round(16 * s), p.hillFar);
      city(ctx, W, horizon, s, H, p);

      // The field.
      ctx.fillStyle = p.ground;
      ctx.fillRect(0, horizon, W, H - horizon);
      ctx.fillStyle = p.groundTop;
      ctx.fillRect(0, horizon, W, 2 * s);
      ctx.fillStyle = p.groundDark;
      ctx.fillRect(0, horizon + 2 * s, W, s);

      const scroll = Math.round(t * 14 * s);
      const tile = 8 * s;
      const off = scroll % tile;
      for (let x = -off; x < W + tile; x += tile) {
        ctx.fillStyle = p.groundTop;
        ctx.fillRect(x, horizon + 5 * s, s, 2 * s);
        ctx.fillRect(x + s, horizon + 4 * s, s, s);
        ctx.fillStyle = p.groundDark;
        ctx.fillRect(x + 3 * s, horizon + 12 * s, s, s);
      }
      // A light scatter of grass speckles gives the broad field some depth
      // as it scrolls, without breaking the flat pixel look.
      ctx.globalAlpha = 0.2;
      for (let i = 0; i < 34; i += 1) {
        const x = Math.round((((i * 53 * s - scroll * 0.5) % W) + W) % W);
        const y = horizon + 16 * s + ((i * 37 * s) % Math.max(1, H - horizon - 22 * s));
        ctx.fillStyle = i % 3 ? p.groundDark : p.groundTop;
        ctx.fillRect(x, y, s, s);
      }
      ctx.globalAlpha = 1;

      // Flowers and the bin roll past on the field.
      const flowerColors = { p: p.petal, y: p.pollen, g: p.stem };
      const flowerSpan = 92 * s;
      for (let i = 0; i < 4; i += 1) {
        const span = W + 50 * s;
        const x = Math.round((((i * flowerSpan - scroll * 0.82) % span) + span) % span - 25 * s);
        sprite(ctx, FLOWER, x, horizon - 4 * s, s, flowerColors);
      }
      const binColors = { b: p.binBody, l: p.binLid, d: p.binDark, h: p.binDark };
      const binSpan = 310 * s;
      for (let i = 0; i < 2; i += 1) {
        const span = W + 80 * s;
        const x = Math.round((((i * binSpan + 110 * s - scroll * 0.66) % span) + span) % span - 40 * s);
        sprite(ctx, BIN, x, horizon - 8 * s, s, binColors);
      }

      // Fireflies at night.
      if (day < 0.55) {
        ctx.fillStyle = p.firefly;
        for (let i = 0; i < 6; i += 1) {
          const x = Math.round(W * 0.12 + i * W * 0.15 + Math.sin(t * 1.3 + i) * 3 * s);
          const y = Math.round(horizon - (8 + i * 3) * s + Math.sin(t * 1.9 + i * 1.4) * 2 * s);
          ctx.globalAlpha = (1 - day) * (0.35 + 0.65 * Math.abs(Math.sin(t * 2.2 + i)));
          ctx.fillRect(x, y, s, s);
        }
        ctx.globalAlpha = 1;
      }

      // The cat, running in place while the world goes by.
      const frame = ((Math.floor(t * 8) % 4) + 4) % 4;
      const bob = frame === 1 || frame === 3 ? s : 0;
      const catX = Math.round(W * 0.38);
      const catY = Math.round(horizon - 11 * s + bob);
      sprite(ctx, CAT[frame], catX, catY, s, { '#': '#F2A03D', d: '#2B1B12', w: '#FFE8C8' });

      if (frame === 1 || frame === 3) {
        ctx.globalAlpha = 0.45;
        ctx.fillStyle = p.groundTop;
        ctx.fillRect(catX - 3 * s, horizon + 3 * s, s, s);
        ctx.fillRect(catX - 6 * s, horizon + 2 * s, s, s);
        ctx.globalAlpha = 1;
      }
    };

    // While the page scrolls the frame holds, and so does the clock.
    let paused = 0;
    const loop = (now: number) => {
      if (!running) return;
      raf = requestAnimationFrame(loop);
      if (document.hidden) return;
      if (scrollBusy()) {
        if (!paused) paused = now;
        return;
      }
      if (paused) {
        start += now - paused;
        paused = 0;
      }
      if (now - last < 1000 / 60 - 2) return;
      last = now;
      draw(now);
    };

    const sync = () => {
      const want = !still && onScreen && !document.hidden && !(matchMedia('(prefers-reduced-motion: reduce)').matches || lowPower());
      if (want && !running) {
        running = true;
        last = 0;
        start = performance.now();
        raf = requestAnimationFrame(loop);
      } else if (!want && running) {
        running = false;
        cancelAnimationFrame(raf);
      }
    };

    size();
    // Resizing clears the canvas: paint the new size at once.
    const ro = new ResizeObserver(() => {
      size();
      draw(shownAt || performance.now());
    });
    ro.observe(cv);

    const io = new IntersectionObserver(([e]) => {
      onScreen = e.isIntersecting;
      sync();
    });
    io.observe(el);
    document.addEventListener('visibilitychange', sync);
    sync();
    if (!running) draw(start + 8000);

    return () => {
      running = false;
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      document.removeEventListener('visibilitychange', sync);
    };
  }, [still]);

  return (
    <div
      ref={wrap}
      aria-hidden="true"
      className={`pointer-events-none -z-10 overflow-hidden ${compact ? 'absolute inset-0' : 'fixed inset-0 lp-bg-fixed'}${className ? ` ${className}` : ''}`}
      style={{ background: bgCss('pixel', color, color2) }}
    >
      <canvas ref={canvas} className="block h-full w-full" style={{ imageRendering: 'pixelated' }} />
    </div>
  );
}

"use client";

import * as React from "react";

import { cn } from "@/lib/utils";

export type GridPulseProps = Omit<
  React.ComponentPropsWithoutRef<"div">,
  "children"
> & {
  /** Cell size in px. The hairlines and the lit boxes share it. */
  cell?: number;
  /** How far from the pointer a cell can still catch light, in cells. */
  reach?: number;
  /** How many blocks light on their own each beat, so the grid is never dead. */
  ambient?: number;
  /** A lid on lit area (in base cells), so a fast sweep cannot flood the field. */
  maxLit?: number;
  /**
   * Elements whose lines of text the light holds back from, looked up
   * inside the grid's parent.
   */
  avoid?: string;
  /**
   * Marks that occasionally ride inside a lit block, drawn as vector paths on
   * the same canvas, tinted with the text colour. A string is a 24×24 path;
   * an object carries its own viewBox size (scaled and centred into 24×24)
   * and fill rule. Empty = plain boxes.
   */
  logos?: (string | { d: string; w: number; h: number; x?: number; y?: number; rule?: "evenodd" })[];
  /** Chance any given lit block carries a mark, 0 to 1. */
  logoChance?: number;
  /**
   * Lit blocks can come in several sizes, measured in cells. `[1]` (default)
   * keeps the fine uniform grid; `[1, 2, 3]` mixes small, medium and large
   * filled boxes on the same lattice. Size is chosen per grid position, so a
   * given area keeps its scale instead of flickering.
   */
  blockSizes?: number[];
  /** How often each size in `blockSizes` is picked, aligned by index. */
  blockWeights?: number[];
  /**
   * `square` (default) is the plain lattice. `hex` is a pointy-top honeycomb,
   * where `cell` is each hexagon's width (flat side to flat side); hexagons
   * always light one at a time, so `blockSizes` is ignored.
   */
  shape?: "square" | "hex";
  /** Lit cells only: the honeycomb itself is drawn behind (HeroGrid, app/hive.css). */
  bare?: boolean;
};

/** Hue at the top of the field and how far it turns by the bottom: yellow,
 *  through orange, red, magenta and blue, to green. */
const HUE_TOP = 60;
const HUE_SPAN = 270;
/**
 * Each cell takes one of these lightnesses, so a sweep reads as a field of
 * tints rather than one flat colour. On a dark ground the pale end of the
 * ladder would fade through grey, so it starts deeper there.
 */
const TINTS = [88, 80, 72, 64, 56];
const TINTS_DARK = [72, 65, 58, 51, 44];
/** How faint a cell goes right behind a line of text. */
const FAINT = 0.13;
/** How many cells it takes to come back up to full strength. */
const FADE = 2.2;
/** Clearing kept around each line of text, in px. */
const PAD = 5;
const FADE_IN = 160;
const FADE_OUT = 750;

type Block = {
  col: number;
  row: number;
  /** Side length in cells: 1 = single cell, 2/3 = merged medium/large box. */
  span: number;
  colour: string;
  /** How much of its colour the block is allowed, 0 to 1. */
  dim: number;
  born: number;
  /** When it starts to fade out. */
  until: number;
  /** Index into the logos prop, -1 = no mark. */
  logo: number;
};

const easeOut = (t: number) => 1 - (1 - t) ** 2;
const SQRT3 = Math.sqrt(3);

/** Row radius for a cell width, on whole pixels so tiles repeat without a seam. */
const hexRadius = (cell: number) => Math.round(cell / SQRT3);

/** A pointy-top hexagon with rounded corners, inset so neighbours never touch. */
const roundedHex = (cx: number, cy: number, cell: number, inset = 0.08) => {
  const r = hexRadius(cell) * (1 - inset);
  const cut = r * 0.16;
  const p = Array.from({ length: 6 }, (_, i) => {
    const a = (Math.PI / 180) * (60 * i - 90);
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)] as const;
  });
  const to = (a: readonly [number, number], b: readonly [number, number]) => {
    const t = cut / Math.hypot(b[0] - a[0], b[1] - a[1]);
    return `${(a[0] + (b[0] - a[0]) * t).toFixed(2)},${(a[1] + (b[1] - a[1]) * t).toFixed(2)}`;
  };
  return `${p
    .map((c, i) => `${i ? "L" : "M"}${to(c, p[(i + 5) % 6])}Q${c[0].toFixed(2)},${c[1].toFixed(2)} ${to(c, p[(i + 1) % 6])}`)
    .join("")}Z`;
};

/**
 * One repeat of the honeycomb, `cell` wide and 3 radii tall: the
 * hexagon in the middle row plus the neighbours that cross the tile edges,
 * so tiles meet without a seam.
 */
const honeycombPath = (cell: number) => {
  const r = hexRadius(cell);
  const at = (cx: number, cy: number) => roundedHex(cx, cy, cell);
  return [
    at(cell / 2, r),
    at(0, 2.5 * r),
    at(cell, 2.5 * r),
    at(0, -0.5 * r),
    at(cell, -0.5 * r),
  ].join("");
};
const easeIn = (t: number) => t * t;

/** Stable 0–1 value for a grid position, same cell always asks for the same
 *  block size, so the field settles into a readable mix instead of jittering. */
const jitter = (col: number, row: number) => {
  let h = (Math.imul(col + 1, 73856093) ^ Math.imul(row + 1, 19349663)) >>> 0;
  h = (h ^ (h >>> 13)) >>> 0;
  return (h % 1000) / 1000;
};

/**
 * A fine grid that takes colour where the pointer passes and lets it go a
 * moment later, with a few cells lighting on their own. The spectrum runs
 * down the field like a printed colour chart, so a sweep reveals one
 * coherent band of colour rather than confetti.
 *
 * Place it inside a positioned container, under the content. It is
 * decoration only: hidden from assistive tech, transparent to the pointer,
 * drawn on one canvas that sleeps whenever nothing is lit, paused off screen,
 * and still for readers who ask for reduced motion.
 */
export function GridPulse({
  cell = 24,
  reach = 2.6,
  ambient = 2,
  maxLit = 180,
  avoid = "[data-grid-avoid]",
  logos,
  logoChance = 0.14,
  blockSizes,
  blockWeights,
  shape = "square",
  bare = false,
  className,
  style,
  ...props
}: GridPulseProps) {
  const box = React.useRef<HTMLDivElement>(null);
  const canvas = React.useRef<HTMLCanvasElement>(null);
  const sizesKey = (blockSizes ?? []).join(",");
  const weightsKey = (blockWeights ?? []).join(",");
  const hex = shape === "hex";
  const patternId = `gp-hex-${React.useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;

  React.useEffect(() => {
    const el = box.current;
    const paper = canvas.current;
    const ctx = paper?.getContext("2d");
    if (!el || !paper || !ctx) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    let cols = 1;
    let rows = 1;
    // Honeycomb geometry: circumradius and row step (rows interlock by 1.5r).
    const radius = hexRadius(cell);
    const stepY = hex ? 1.5 * radius : cell;
    const cellPath = new Path2D(roundedHex(0, 0, cell));
    /** Centre of a cell in px. Hex rows alternate: even rows sit half a cell in. */
    const centre = (col: number, row: number) =>
      hex
        ? { x: col * cell + (row & 1 ? 0 : cell / 2), y: radius + row * stepY }
        : { x: col * cell + cell / 2, y: row * cell + cell / 2 };
    /** The cell under a point. */
    const cellAt = (x: number, y: number) => {
      if (!hex) return { col: Math.floor(x / cell), row: Math.floor(y / cell) };
      const r0 = Math.round((y - radius) / stepY);
      let best = { col: 0, row: 0 };
      let bestD = Number.POSITIVE_INFINITY;
      for (let row = r0 - 1; row <= r0 + 1; row++) {
        const c0 = Math.round((x - (row & 1 ? 0 : cell / 2)) / cell);
        for (let col = c0 - 1; col <= c0 + 1; col++) {
          const c = centre(col, row);
          const d = (c.x - x) ** 2 + (c.y - y) ** 2;
          if (d < bestD) {
            bestD = d;
            best = { col, row };
          }
        }
      }
      return best;
    };
    let width = 0;
    let height = 0;
    let clear: DOMRect[] = [];
    // A band (HeroGridBand) sits beside the page's words, not around them.
    const textBox = (el.closest("[data-grid-band]") ?? el).parentElement ?? document.body;
    let tints = TINTS;
    /** The grid's text colour, read once per theme change (never per frame: it forces a style recalc). */
    let markColor = "";
    const blocks = new Map<string, Block>();

    // Sizes a lit block may take, largest first, with the cutoff each one
    // needs to be chosen. `[1]` keeps the original uniform grid.
    const sizes = (!hex && blockSizes && blockSizes.length > 0 ? blockSizes : [1])
      .map((s) => Math.max(1, Math.round(s)))
      .sort((a, b) => b - a);
    const weights = sizes.map((_, i) => blockWeights?.[i] ?? 1);
    const weightSum = weights.reduce((a, b) => a + b, 0) || 1;
    const cuts: number[] = [];
    let acc = 0;
    for (const w of weights) {
      acc += w / weightSum;
      cuts.push(acc);
    }
    /** Block side (in cells) a position asks for. Stable per position. */
    const spanAt = (col: number, row: number) => {
      const r = jitter(col, row);
      for (let i = 0; i < cuts.length; i++) if (r <= cuts[i]) return sizes[i];
      return sizes[sizes.length - 1];
    };

    // Channel marks, compiled once to Path2D so the canvas can stroke them
    // like any other path. A missing path simply never draws.
    const paths = (logos ?? [])
      .map((mark) => {
        try {
          if (typeof mark === "string") return { p: new Path2D(mark), rule: "nonzero" as CanvasFillRule };
          const size = Math.max(mark.w, mark.h);
          const p = new Path2D();
          p.addPath(
            new Path2D(mark.d),
            new DOMMatrix()
              .scale(24 / size)
              .translate((size - mark.w) / 2 - (mark.x ?? 0), (size - mark.h) / 2 - (mark.y ?? 0)),
          );
          return { p, rule: (mark.rule ?? "nonzero") as CanvasFillRule };
        } catch {
          return null;
        }
      });

    // Light or dark ground, read from the text colour the grid inherits,
    // so it follows any theme switch: a class, an attribute or the system.
    // Resolved through a pixel, since computed colours may be oklch.
    const probe = document.createElement("canvas").getContext("2d", {
      willReadFrequently: true,
    });
    const readTheme = () => {
      markColor = getComputedStyle(el).color;
      if (!probe) return;
      probe.clearRect(0, 0, 1, 1);
      probe.fillStyle = markColor;
      probe.fillRect(0, 0, 1, 1);
      const [r, g, b] = probe.getImageData(0, 0, 1, 1).data;
      const light = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.5;
      tints = light ? TINTS_DARK : TINTS;
    };

    // Protect the lines of text, not the boxes that hold them: a paragraph
    // set to a measure keeps that width on its short last line too, and the
    // box would hold a band of cells dark where there is nothing to read.
    const measureText = () => {
      const bounds = el.getBoundingClientRect();
      const scope = textBox;
      clear = [...scope.querySelectorAll(avoid)].flatMap((node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const lines = [...range.getClientRects()].filter(
          (r) => r.width > 0 && r.height > 0,
        );
        const boxes = lines.length > 0 ? lines : [node.getBoundingClientRect()];
        return boxes.map(
          (r) =>
            new DOMRect(
              r.left - bounds.left - PAD,
              r.top - bounds.top - PAD,
              r.width + PAD * 2,
              r.height + PAD * 2,
            ),
        );
      });
    };

    const measure = () => {
      width = el.clientWidth;
      height = el.clientHeight;
      // A honeycomb needs one extra column for the offset rows' right edge.
      cols = Math.max(1, Math.ceil(width / cell) + (hex ? 1 : 0));
      rows = Math.max(1, Math.ceil(height / stepY) + (hex ? 1 : 0));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      paper.width = Math.round(width * dpr);
      paper.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      readTheme();
      measureText();
      wake();
    };

    /**
     * How bright a cell may be, by its distance from the nearest line of
     * text. Cells behind the words go faint rather than dark: a hole cut in
     * the grid reads as a fault, a dip in brightness reads as depth.
     */
    const brightness = (x: number, y: number) => {
      let nearest = Number.POSITIVE_INFINITY;
      for (const r of clear) {
        const dx = Math.max(r.left - x, 0, x - r.right);
        const dy = Math.max(r.top - y, 0, y - r.bottom);
        nearest = Math.min(nearest, Math.hypot(dx, dy));
        if (nearest === 0) break;
      }
      if (nearest === Number.POSITIVE_INFINITY) return 1;
      // Hero cells are big: count from the cell's edge, not its middle.
      if (bare) nearest = Math.max(0, nearest - radius * 0.9);
      return FAINT + (1 - FAINT) * Math.min(1, nearest / (FADE * cell));
    };

    const ink = (row: number) => {
      const t = rows > 1 ? Math.min(1, row / (rows - 1)) : 0;
      const hue = (((HUE_TOP - t * HUE_SPAN) % 360) + 360) % 360;
      const tint = tints[Math.floor(Math.random() * tints.length)];
      return `hsl(${Math.round(hue)} 94% ${tint}%)`;
    };

    // One loop draws every block; it runs only while something is lit.
    let frame = 0;
    const draw = (now: number) => {
      frame = 0;
      ctx.clearRect(0, 0, width, height);
      for (const [key, b] of blocks) {
        let alpha: number;
        if (now < b.until) {
          alpha = easeOut(Math.min(1, (now - b.born) / FADE_IN));
        } else {
          const t = (now - b.until) / FADE_OUT;
          if (t >= 1) {
            blocks.delete(key);
            continue;
          }
          alpha = 1 - easeIn(t);
        }
        const a = alpha * b.dim;
        let x = b.col * cell;
        let y = b.row * cell;
        const side = b.span * cell;
        ctx.globalAlpha = a;
        ctx.fillStyle = b.colour;
        // Inset by the hairline, so the lattice still shows between blocks.
        if (hex) {
          const c = centre(b.col, b.row);
          ctx.save();
          ctx.translate(c.x, c.y);
          ctx.fill(cellPath);
          ctx.restore();
          // The mark sits in a cell-sized square centred on the hexagon.
          x = c.x - cell / 2;
          y = c.y - cell / 2;
        } else {
          ctx.fillRect(x + 1, y + 1, side - 1, side - 1);
        }
        // Channel mark riding in the block, in ink so it reads on the tint.
        const p = b.logo >= 0 ? paths[b.logo] : null;
        if (p) {
          const inset = side * 0.28;
          const size = side - inset * 2;
          ctx.save();
          ctx.globalAlpha = Math.min(1, a * 1.6);
          ctx.translate(x + inset, y + inset);
          ctx.scale(size / 24, size / 24);
          ctx.fillStyle = markColor;
          ctx.fill(p.p, p.rule);
          ctx.restore();
        }
      }
      ctx.globalAlpha = 1;
      if (blocks.size > 0) frame = requestAnimationFrame(draw);
    };
    const wake = () => {
      if (!frame) frame = requestAnimationFrame(draw);
    };

    const lit = (col: number, row: number) => {
      for (const b of blocks.values()) {
        if (
          col >= b.col &&
          col < b.col + b.span &&
          row >= b.row &&
          row < b.row + b.span
        )
          return true;
      }
      return false;
    };
    const area = (col: number, row: number, span: number) => {
      for (let dy = 0; dy < span; dy++)
        for (let dx = 0; dx < span; dx++)
          if (lit(col + dx, row + dy)) return false;
      return true;
    };
    const covered = () => {
      let n = 0;
      for (const b of blocks.values()) n += b.span * b.span;
      return n;
    };

    /** Lights one block, unless it is off the grid or already covered. */
    const light = (col: number, row: number, hold: number) => {
      if (col < 0 || row < 0 || col >= cols || row >= rows) return;
      if (covered() >= maxLit) return;
      if (lit(col, row)) return;
      // The size this position asks for, shrunk until it fits the grid and
      // the free space around it, so a big box never clips or overlaps.
      let span = spanAt(col, row);
      while (span > 1 && !area(col, row, span)) span--;
      if (span > 1 && (col + span > cols || row + span > rows)) {
        span = Math.min(span, cols - col, rows - row);
      }
      if (span < 1 || !area(col, row, span)) return;
      const now = performance.now();
      const dim = hex
        ? brightness(centre(col, row).x, centre(col, row).y)
        : brightness(col * cell + (span * cell) / 2, row * cell + (span * cell) / 2);
      blocks.set(`${col},${row},${span}`, {
        col,
        row,
        span,
        colour: ink(row),
        dim,
        born: now,
        until: now + hold,
        logo:
          // No logo on a cell that touches the words.
          paths.length > 0 && !(bare && dim <= FAINT) && Math.random() < logoChance
            ? Math.floor(Math.random() * paths.length)
            : -1,
      });
      wake();
    };

    // The pointer paints. Cells further from it catch light less often, so
    // the edge of the trail breaks up instead of moving as a block.
    let pending = 0;
    let at: { x: number; y: number } | null = null;
    const paint = () => {
      pending = 0;
      if (!at) return;
      const { col: cx, row: cy } = cellAt(at.x, at.y);
      const here = centre(cx, cy);
      // Hex rows are closer than a cell, so look one row further out.
      const span = Math.ceil(reach) + (hex ? 1 : 0);
      for (let dy = -span; dy <= span; dy++) {
        for (let dx = -span; dx <= span; dx++) {
          const there = centre(cx + dx, cy + dy);
          const away = Math.hypot(there.x - here.x, there.y - here.y) / cell;
          if (away > reach) continue;
          if (Math.random() > 1 - away / (reach + 0.6)) continue;
          light(cx + dx, cy + dy, 260 + Math.random() * 900);
        }
      }
    };
    // Listened for on the window, because the grid sits under the content
    // and never receives the pointer itself.
    const onMove = (event: PointerEvent) => {
      // Off screen the grid has nothing to show: skip the layout read and the
      // redraw that every mouse move anywhere on the page used to cost.
      if (!visible || document.hidden) return;
      const bounds = el.getBoundingClientRect();
      at = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
      if (!pending) pending = requestAnimationFrame(paint);
    };

    // A few cells find their own way on, so the grid is alive on arrival and
    // on a screen with no pointer at all. Paused while out of sight.
    let visible = true;
    let beat = 0;
    const drift = () => {
      // The honeycomb reads best with a steadier stream of lit cells than the square grid.
      beat = window.setTimeout(drift, hex ? 600 + Math.random() * 900 : 1400 + Math.random() * 1800);
      if (!visible || document.hidden) return;
      for (let i = 0; i < ambient; i++) {
        light(
          Math.floor(Math.random() * cols),
          Math.floor(Math.random() * rows),
          hex ? 1000 + Math.random() * 1700 : 900 + Math.random() * 1600,
        );
      }
    };
    beat = window.setTimeout(drift, hex ? 300 : 500);

    const sight = new IntersectionObserver(([entry]) => {
      visible = entry?.isIntersecting ?? true;
    });
    sight.observe(el);
    const resize = new ResizeObserver(measure);
    resize.observe(el);
    // Text added, removed or rewritten moves the lines to hold back from.
    let recheck = 0;
    // Only changes to the protected text count: a live demo typing next to the
    // headline mutates the DOM every few ms, and re-measuring every line of
    // text on each of those forced a layout per keystroke (jank on phones).
    const touchesText = (r: MutationRecord) => {
      const at = r.target instanceof Element ? r.target : r.target.parentElement;
      if (at?.closest(avoid)) return true;
      if (r.type !== "childList") return false;
      const hit = (n: Node) => n instanceof Element && (n.matches(avoid) || !!n.querySelector(avoid));
      return [...r.addedNodes].some(hit) || [...r.removedNodes].some(hit);
    };
    const copy = new MutationObserver((records) => {
      if (!records.some(touchesText)) return;
      if (!recheck) {
        recheck = requestAnimationFrame(() => {
          recheck = 0;
          measureText();
        });
      }
    });
    copy.observe(textBox, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    const theme = new MutationObserver(readTheme);
    theme.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style", "data-theme"],
    });
    const themed = el.closest("[data-theme-root]");
    if (themed) theme.observe(themed, { attributes: true, attributeFilter: ["class"] });
    const scheme = window.matchMedia("(prefers-color-scheme: dark)");
    scheme.addEventListener("change", readTheme);
    measure();
    // Lines of text move once the web fonts arrive.
    document.fonts?.ready.then(measureText).catch(() => {});
    window.addEventListener("pointermove", onMove, { passive: true });

    return () => {
      sight.disconnect();
      resize.disconnect();
      copy.disconnect();
      cancelAnimationFrame(recheck);
      theme.disconnect();
      scheme.removeEventListener("change", readTheme);
      cancelAnimationFrame(frame);
      cancelAnimationFrame(pending);
      clearTimeout(beat);
      window.removeEventListener("pointermove", onMove);
    };
  }, [cell, reach, ambient, maxLit, avoid, logos, logoChance, sizesKey, weightsKey, hex, bare]);

  return (
    <div
      ref={box}
      aria-hidden
      data-slot="grid-pulse"
      className={cn(
        "pointer-events-none absolute inset-0 overflow-hidden",
        // The hairlines, faint on their own so the lit cells keep full ink.
        // Override with --grid-pulse-line.
        "[--grid-pulse-line:color-mix(in_oklab,var(--color-ink)_7%,transparent)]",
        // Long soft fade toward the bottom, so the field dissolves instead
        // of ending on a line.
        "[mask-image:linear-gradient(to_bottom,#000_40%,transparent_100%)]",
        className,
      )}
      style={
        {
          "--grid-pulse-cell": `${cell}px`,
          ...(hex
            ? {}
            : {
                backgroundImage:
                  "linear-gradient(to right, var(--grid-pulse-line) 1px, transparent 1px), linear-gradient(to bottom, var(--grid-pulse-line) 1px, transparent 1px)",
                backgroundSize: "var(--grid-pulse-cell) var(--grid-pulse-cell)",
              }),
          ...style,
        } as React.CSSProperties
      }
      {...props}
    >
      {hex && !bare ? (
        // Its own honeycomb as a tiled SVG pattern, for boxes with their own ground.
        <svg className="absolute inset-0 size-full text-ink opacity-[0.1]">
          <defs>
            <pattern
              id={patternId}
              width={cell}
              height={3 * hexRadius(cell)}
              patternUnits="userSpaceOnUse"
            >
              <path d={honeycombPath(cell)} fill="none" stroke="currentColor" strokeWidth={1} />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill={`url(#${patternId})`} />
        </svg>
      ) : null}
      <canvas ref={canvas} className="absolute inset-0 size-full" />
    </div>
  );
}

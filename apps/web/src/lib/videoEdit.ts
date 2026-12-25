/**
 * The video editor's data and maths (components/VideoEditor.tsx): clips in
 * order, each with its own cut, and text placed on the finished video. No
 * browser media here, so all of it is tested. videoExport.ts makes the file.
 */
export const MAX_CLIPS = 10;
/** Everything is held in memory while it is made, so the result is capped. */
export const MAX_SECONDS = 300;
/** Shortest piece a clip or text can be cut to. */
export const MIN_SECONDS = 0.3;
export const FPS = 30;

export interface Clip {
  id: string;
  file: Blob;
  name: string;
  /** Length of the whole source file. */
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
  /** The kept part, in seconds of the source file. */
  start: number;
  end: number;
  muted: boolean;
}

export type TextStyle = 'outline' | 'box';

export interface TextItem {
  id: string;
  text: string;
  /** Centre of the text, as a share of the frame. */
  x: number;
  y: number;
  /** Letter height as a share of the frame's shorter side. */
  size: number;
  color: string;
  style: TextStyle;
  /** Seconds on the finished video; null means until the end. */
  from: number;
  to: number | null;
}

export type Shape = 'original' | '9:16' | '1:1' | '16:9';

export interface VideoEdit {
  clips: Clip[];
  texts: TextItem[];
  shape: Shape;
  /** Crop clips to fill the frame, instead of showing them whole with bars. */
  fill: boolean;
}

export const clipLength = (c: Pick<Clip, 'start' | 'end'>) => Math.max(0, c.end - c.start);
export const totalLength = (clips: Pick<Clip, 'start' | 'end'>[]) => clips.reduce((n, c) => n + clipLength(c), 0);

/** Where each clip begins on the finished video. */
export function offsetsOf(clips: Pick<Clip, 'start' | 'end'>[]): number[] {
  let at = 0;
  return clips.map((c) => {
    const start = at;
    at += clipLength(c);
    return start;
  });
}

/** The clip playing at a moment of the finished video, and the moment in its file. */
export function clipAt(clips: Pick<Clip, 'start' | 'end'>[], time: number): { index: number; local: number } | null {
  if (!clips.length) return null;
  const offsets = offsetsOf(clips);
  let index = 0;
  for (let i = 0; i < clips.length; i++) if (time >= offsets[i] - 1e-6) index = i;
  const c = clips[index];
  return { index, local: Math.min(c.end, Math.max(c.start, c.start + time - offsets[index])) };
}

/** Cut the clip under this moment in two. Null when a piece would be too short. */
export function splitAt(clips: Clip[], time: number, newId: string): Clip[] | null {
  const hit = clipAt(clips, time);
  if (!hit) return null;
  const c = clips[hit.index];
  if (hit.local - c.start < MIN_SECONDS || c.end - hit.local < MIN_SECONDS) return null;
  return [
    ...clips.slice(0, hit.index),
    { ...c, end: hit.local },
    { ...c, id: newId, start: hit.local },
    ...clips.slice(hit.index + 1),
  ];
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** Size of the finished video. H.264 needs even sides. */
export function frameSize(shape: Shape, first?: Pick<Clip, 'width' | 'height'>): { width: number; height: number } {
  if (shape === '9:16') return { width: 1080, height: 1920 };
  if (shape === '1:1') return { width: 1080, height: 1080 };
  if (shape === '16:9') return { width: 1920, height: 1080 };
  const w = first?.width || 1080;
  const h = first?.height || 1920;
  const scale = Math.min(1, 1920 / Math.max(w, h));
  return { width: even(w * scale), height: even(h * scale) };
}

/** Where a clip is drawn: whole and centred, or cropped to fill. */
export function placeClip(w: number, h: number, frameW: number, frameH: number, fill: boolean) {
  const scale = (fill ? Math.max : Math.min)(frameW / w, frameH / h);
  const dw = w * scale;
  const dh = h * scale;
  return { x: (frameW - dw) / 2, y: (frameH - dh) / 2, w: dw, h: dh };
}

export const textShows = (t: Pick<TextItem, 'from' | 'to'>, time: number) =>
  time >= t.from - 1e-6 && (t.to === null || time < t.to);

/** Break text to a width. Words longer than a line (or scripts without spaces) break inside. */
export function wrapText(text: string, maxWidth: number, measure: (s: string) => number): string[] {
  const lines: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(/(\s+)/)) {
      if (measure(line + word) <= maxWidth) {
        line += word;
        continue;
      }
      if (line.trim()) lines.push(line.trimEnd());
      line = '';
      if (!word.trim()) continue;
      for (const ch of Array.from(word)) {
        if (line && measure(line + ch) > maxWidth) {
          lines.push(line);
          line = '';
        }
        line += ch;
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

type Ctx = CanvasRenderingContext2D;

/**
 * Draw one text. The preview and the finished file both use this, so what is
 * seen is what is made. Returns the box it covers, for picking it up.
 */
export function drawText(ctx: Ctx, t: TextItem, frameW: number, frameH: number, font: string) {
  const px = Math.max(8, t.size * Math.min(frameW, frameH));
  ctx.save();
  ctx.font = `800 ${px}px ${font}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  const lines = wrapText(t.text, frameW * 0.88, (s) => ctx.measureText(s).width);
  const lead = px * 1.24;
  const pad = px * 0.36;
  const w = Math.max(px, ...lines.map((l) => ctx.measureText(l).width)) + pad * 2;
  const h = lines.length * lead + pad;
  const cx = t.x * frameW;
  const cy = t.y * frameH;
  const light = t.color.toLowerCase() !== '#1c1a14';
  if (t.style === 'box') {
    ctx.fillStyle = light ? 'rgba(20,18,16,0.82)' : 'rgba(255,255,255,0.92)';
    ctx.beginPath();
    ctx.roundRect(cx - w / 2, cy - h / 2, w, h, px * 0.3);
    ctx.fill();
  }
  lines.forEach((line, i) => {
    const y = cy + (i - (lines.length - 1) / 2) * lead;
    if (t.style === 'outline') {
      ctx.strokeStyle = light ? 'rgba(20,18,16,0.9)' : 'rgba(255,255,255,0.95)';
      ctx.lineWidth = px * 0.16;
      ctx.strokeText(line, cx, y);
    }
    ctx.fillStyle = t.color;
    ctx.fillText(line, cx, y);
  });
  ctx.restore();
  return { x: cx - w / 2, y: cy - h / 2, w, h };
}

/** Bits per second for a frame size: 8 Mbps at 1080 x 1920. */
export const bitrateFor = (w: number, h: number) => Math.round(Math.max(2e6, 8e6 * ((w * h) / (1080 * 1920))));

/** "1:05.3" */
export function clock(s: number): string {
  const tenths = Math.max(0, Math.round(s * 10));
  const m = Math.floor(tenths / 600);
  return `${m}:${String(Math.floor((tenths % 600) / 10)).padStart(2, '0')}.${tenths % 10}`;
}

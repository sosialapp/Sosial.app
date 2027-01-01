/**
 * Make a stored video fit TikTok's picture-size window before publishing.
 *
 * TikTok rejects a video with picture_size_check_failed when either side is
 * below 360 px or above 4096 px. Low-resolution phone exports (for example
 * 352x624) are the usual cause. Valid videos pass through untouched. Invalid
 * ones are scaled proportionally to the nearest allowed size, transcoded to
 * H.264/yuv420p and stored under converted/ for the publish only.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { storageSign, storageUpload } from './rest';
import { info, warn } from './logger';

const run = promisify(execFile);
export const TT_VIDEO_MIN = 360;
export const TT_VIDEO_MAX = 4096;

export interface TikTokVideoSize {
  width: number;
  height: number;
  changed: boolean;
}

/** Target size inside TikTok's 360..4096 box, or null when the aspect ratio cannot fit. */
export function tiktokVideoSize(width: number, height: number): TikTokVideoSize | null {
  const w = Math.round(width);
  const h = Math.round(height);
  if (!w || !h) return null;
  if (w >= TT_VIDEO_MIN && h >= TT_VIDEO_MIN && w <= TT_VIDEO_MAX && h <= TT_VIDEO_MAX) {
    return { width: w, height: h, changed: false };
  }
  const minSide = Math.min(w, h);
  const maxSide = Math.max(w, h);
  const low = TT_VIDEO_MIN / minSide;
  const high = TT_VIDEO_MAX / maxSide;
  if (low > high) return null;
  const scale = Math.min(Math.max(1, low), high);
  const even = (n: number) => Math.max(TT_VIDEO_MIN, Math.min(TT_VIDEO_MAX, Math.round(n / 2) * 2));
  const targetW = even(w * scale);
  const targetH = even(h * scale);
  if (Math.min(targetW, targetH) < TT_VIDEO_MIN || Math.max(targetW, targetH) > TT_VIDEO_MAX) return null;
  return { width: targetW, height: targetH, changed: targetW !== w || targetH !== h };
}

async function probeSize(url: string): Promise<{ width: number; height: number } | null> {
  const { stdout } = await run('ffprobe', [
    '-v', 'error',
    '-select_streams', 'v:0',
    '-show_streams',
    '-of', 'json',
    url,
  ], { timeout: 30_000, maxBuffer: 1024 * 1024 });
  const parsed = JSON.parse(stdout) as { streams?: { width?: number; height?: number; side_data_list?: { rotation?: number }[]; tags?: { rotate?: string } }[] };
  const s = parsed.streams?.[0];
  let w = Number(s?.width ?? 0);
  let h = Number(s?.height ?? 0);
  const rotation = Number(s?.side_data_list?.find((d) => d?.rotation !== undefined)?.rotation ?? s?.tags?.rotate ?? 0);
  if (Math.abs(Math.round(rotation)) % 180 === 90) [w, h] = [h, w];
  return w > 0 && h > 0 ? { width: w, height: h } : null;
}

async function transcode(inputUrl: string, width: number, height: number): Promise<Buffer> {
  const out = path.join(os.tmpdir(), `ttfit-${randomUUID()}.mp4`);
  try {
    await run('ffmpeg', [
      '-hide_banner',
      '-loglevel', 'error',
      '-y',
      '-threads', '2',
      '-i', inputUrl,
      '-vf', `scale=${width}:${height}:flags=lanczos,setsar=1`,
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '20',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', '128k',
      '-movflags', '+faststart',
      out,
    ], { timeout: 5 * 60_000, maxBuffer: 1024 * 1024 });
    return await readFile(out);
  } finally {
    await unlink(out).catch(() => {});
  }
}

export interface FittedVideo {
  scratch: string;
  bytes: number;
  width: number;
  height: number;
}

/**
 * Fit a stored video only when it falls outside TikTok's limits. Null means the
 * original can be sent as-is. Throws when the aspect ratio cannot fit or the
 * conversion fails, before anything is posted.
 */
export async function fitTikTokVideo(storagePath: string): Promise<FittedVideo | null> {
  let url = '';
  try {
    url = await storageSign('post-media', storagePath, 300);
  } catch (e: any) {
    warn(`tiktok video fit: could not sign ${storagePath}: ${String(e?.message ?? e).slice(0, 120)}`);
    return null;
  }
  let size: { width: number; height: number } | null = null;
  try {
    size = await probeSize(url);
  } catch (e: any) {
    warn(`tiktok video fit: could not inspect ${storagePath}: ${String(e?.message ?? e).slice(0, 120)}`);
    return null;
  }
  if (!size) return null;
  const plan = tiktokVideoSize(size.width, size.height);
  if (!plan) {
    throw new Error(
      `TikTok cannot take this video's aspect ratio (${size.width}x${size.height}). Each side must be between ${TT_VIDEO_MIN} and ${TT_VIDEO_MAX} pixels, so trim or crop it and retry.`,
    );
  }
  if (!plan.changed) return null;
  let buf: Buffer;
  try {
    buf = await transcode(url, plan.width, plan.height);
  } catch (e: any) {
    const detail = String(e?.stderr ?? e?.message ?? e).trim().slice(0, 200);
    throw new Error(`TikTok video resize failed (${size.width}x${size.height} -> ${plan.width}x${plan.height}): ${detail}`);
  }
  const scratch = `converted/ttvideo-${randomUUID()}.mp4`;
  await storageUpload('post-media', scratch, buf, 'video/mp4');
  info(`tiktok video fit: ${size.width}x${size.height} -> ${plan.width}x${plan.height}, ${buf.length}b`);
  return { scratch, bytes: buf.length, width: plan.width, height: plan.height };
}

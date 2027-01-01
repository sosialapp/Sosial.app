/**
 * The cover a person picked for a TikTok video, made safe to send.
 *
 * TikTok takes a moment of the video (both APIs), or an own picture (Business
 * accounts only, custom_thumbnail_url). No choice means nothing is sent and
 * TikTok uses the first frame, as before.
 */
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { coverImage } from './coverImage';
import { info } from './logger';
import { pullUrl } from './mediaPull';
import { storageUpload } from './rest';
import { storedVideoLengthMs } from './videoLength';

/** Stay this far from the end: TikTok rounds a time up to the next frame.
 *  KEEP IN STEP with apps/web/src/lib/tiktokCover.ts and src/utils/covers.ts. */
export const COVER_END_GAP_MS = 250;
/** TikTok's limits for an own picture. */
const LONG_SIDE = 1920;
const SHORT_SIDE = 1080;
const MIN_SIDE = 360;

/** The picked moment, never past the last frame. An unknown length changes nothing. */
export function coverWithin(ms: number, lengthMs: number | null | undefined): number {
  const wanted = Math.max(0, Math.round(ms));
  return lengthMs && lengthMs > 0 ? Math.min(wanted, Math.max(0, lengthMs - COVER_END_GAP_MS)) : wanted;
}

/** The moment to send for this video, or undefined when none was picked. */
export async function coverMoment(
  ms: number | undefined,
  video: { storage_path: string; duration_ms?: number | null; byte_size?: number | null },
): Promise<number | undefined> {
  if (ms === undefined || ms <= 0) return ms;
  const length = video.duration_ms || (await storedVideoLengthMs(video.storage_path, video.byte_size));
  const safe = coverWithin(ms, length);
  if (safe !== Math.round(ms)) info(`tiktok: cover time ${Math.round(ms)} ms is past the end (${length} ms), using ${safe} ms`);
  return safe;
}

/** Fits a picture into TikTok's box, or says why it can't. */
export async function fitCover(bytes: Buffer): Promise<Buffer> {
  const meta = await sharp(bytes, { failOn: 'none' }).metadata().catch(() => null);
  const turned = (meta?.orientation ?? 1) >= 5;
  const w = (turned ? meta?.height : meta?.width) ?? 0;
  const h = (turned ? meta?.width : meta?.height) ?? 0;
  if (!w || !h) throw new Error('Cover image: the picture can’t be opened.');
  const wide = w > h;
  const box = { width: wide ? LONG_SIDE : SHORT_SIDE, height: wide ? SHORT_SIDE : LONG_SIDE };
  const scale = Math.min(1, box.width / w, box.height / h);
  if (Math.round(Math.min(w, h) * scale) < MIN_SIDE) {
    throw new Error(`Cover image: too small for TikTok, both sides need at least ${MIN_SIDE} pixels.`);
  }
  return sharp(bytes, { failOn: 'none' })
    .rotate()
    .resize({ ...box, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 90 })
    .toBuffer();
}

/**
 * A link TikTok can pull the own picture from, on our verified domain. The
 * fitted copy (scratch) is deleted by the caller once TikTok has it. A picture
 * that can't be used is an error, before anything is posted.
 */
export async function ownCoverLink(options: any, ttlSec: number): Promise<{ url: string; scratch: string } | null> {
  const cover = await coverImage({ cover_path: options?.ttCoverPath, cover_url: options?.ttCoverUrl });
  if (!cover) return null;
  const jpg = await fitCover(Buffer.from(await cover.blob.arrayBuffer()));
  const scratch = `converted/ttcover-${randomUUID()}.jpg`;
  await storageUpload('post-media', scratch, jpg, 'image/jpeg');
  return { url: pullUrl(scratch, 'cover.jpg', ttlSec), scratch };
}

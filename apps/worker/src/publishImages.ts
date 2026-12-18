/**
 * Publish-time image normalization for networks with strict image rules.
 *
 * Instagram feed accepts only 4:5 … 1.91:1 and has a ~320 px floor and 1080 px
 * comfort width. Template canvases are often authored for stories (9:16) or as
 * a square, so a feed post fails with "this aspect ratio is not supported".
 * We crop to the closest allowed ratio, re-encode to JPEG and host the result
 * in the media store for the duration of the publish.
 *
 * TikTok photos are normalized by the photo host instead (it owns the domain
 * TikTok has to pull from); see apps/tiktok-photo-host/server.js.
 *
 * The rule functions are pure so they can be unit-tested without sharp/network.
 */
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { storageDownload, storageSign } from './rest';
import { r2Configured, r2GetUrl, r2Key, r2PutObject, r2Remove } from './storage';
import { info } from './logger';

/** Instagram feed allows 4:5 portrait … 1.91:1 landscape. */
export const IG_MIN_RATIO = 4 / 5;
export const IG_MAX_RATIO = 1.91;
/** The width Instagram recommends; anything larger is downscaled. */
export const IG_MAX_WIDTH = 1080;
/** 4:5 at 1080 wide is 1350 tall. */
export const IG_MAX_HEIGHT = 1350;
/** Instagram stories use a 9:16 frame, cap the long side at 1920. */
export const IG_STORY_MAX_WIDTH = 1080;
export const IG_STORY_MAX_HEIGHT = 1920;
/** Instagram's hard floor, per its media specs. */
export const IG_MIN_WIDTH = 320;
/** Instagram feed images are capped at 8 MB. */
export const IG_MAX_BYTES = 8 * 1024 * 1024;

export interface PublishImage {
  storage_path: string;
  mime_type: string | null;
}

export interface HostedImage {
  url: string;
  /** The converted object to delete once the network has ingested it. */
  scratchKey?: string;
  /** True when the bytes were re-encoded, false when the original was used. */
  converted: boolean;
}

/**
 * The output size for an image, cropped to the closest allowed Instagram
 * ratio and scaled into the feed's comfortable box. Never enlarges a normal
 * photo (only tiny ones, up to Instagram's 320 px floor).
 */
export function instagramTarget(w: number, h: number): { width: number; height: number; changed: boolean } {
  if (!w || !h) return { width: Math.max(1, w), height: Math.max(1, h), changed: false };
  const ratio = w / h;
  const target = Math.min(IG_MAX_RATIO, Math.max(IG_MIN_RATIO, ratio));

  // The largest box with the allowed ratio that fits the 1080-wide feed.
  let width = IG_MAX_WIDTH;
  let height = Math.round(width / target);
  if (height > IG_MAX_HEIGHT) {
    height = IG_MAX_HEIGHT;
    width = Math.round(height * target);
  }
  // Shrink the box to the source so an ordinary photo is never upscaled.
  const scale = Math.min(1, w / width, h / height);
  width = Math.max(1, Math.round(width * scale));
  height = Math.max(1, Math.round(height * scale));
  // Instagram's floor is 320 px wide; a tiny original is the one case we grow.
  if (width < IG_MIN_WIDTH) {
    height = Math.max(1, Math.round((height * IG_MIN_WIDTH) / width));
    width = IG_MIN_WIDTH;
  }
  return { width, height, changed: width !== w || height !== h };
}

/** Width/height after applying EXIF orientation (sharp's metadata is raw). */
function orientedSize(meta: sharp.Metadata): { w: number; h: number } {
  const w = meta.width ?? 0;
  const h = meta.height ?? 0;
  const swap = (meta.orientation ?? 1) >= 5;
  return swap ? { w: h, h: w } : { w, h };
}

/** Scale a story image to fit inside 1080x1920 without cropping. */
export function instagramStoryTarget(w: number, h: number): { width: number; height: number } {
  if (!w || !h) return { width: Math.max(1, w), height: Math.max(1, h) };
  const scale = Math.min(1, IG_STORY_MAX_WIDTH / w, IG_STORY_MAX_HEIGHT / h);
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
  };
}

async function instagramJpeg(
  image: PublishImage,
  target: { width: number; height: number },
  fit: 'cover' | 'inside',
): Promise<HostedImage> {
  const original = await storageSign('post-media', image.storage_path, 3600);
  const buf = await storageDownload(original);
  if (!r2Configured()) {
    throw new Error('Instagram image needs converting but the worker has no media store configured, reconnect storage and retry.');
  }
  const meta = await sharp(buf, { failOn: 'none' }).metadata();
  const { w, h } = orientedSize(meta);
  const jpg = await sharp(buf, { failOn: 'none' })
    .rotate()
    .resize({ width: target.width, height: target.height, fit, position: 'centre', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 90, mozjpeg: true })
    .toBuffer();
  const objectKey = r2Key('post-media', `converted/${randomUUID()}.jpg`);
  await r2PutObject(objectKey, jpg, 'image/jpeg');
  info(`instagram: image ${w}x${h} -> ${target.width}x${target.height}, ${jpg.length}b`);
  return { url: await r2GetUrl(objectKey, 3600), scratchKey: objectKey, converted: true };
}

/**
 * A public URL Instagram will accept for one feed image. Always re-encodes to
 * a JPEG, because Instagram rejects PNG, WebP, HEIC, GIF and other formats
 * with "image format is not supported". Callers delete `scratchKey` once the
 * publish finishes.
 */
export async function instagramFeedImage(image: PublishImage): Promise<HostedImage> {
  const original = await storageSign('post-media', image.storage_path, 3600);
  const buf = await storageDownload(original);
  const meta = await sharp(buf, { failOn: 'none' }).metadata();
  const { w, h } = orientedSize(meta);
  if (!w || !h) return { url: original, converted: false };
  const target = instagramTarget(w, h);
  return instagramJpeg(image, target, 'cover');
}

/** Same JPEG guarantee for story images; keeps the aspect ratio and only caps size. */
export async function instagramStoryImage(image: PublishImage): Promise<HostedImage> {
  const original = await storageSign('post-media', image.storage_path, 3600);
  const buf = await storageDownload(original);
  const meta = await sharp(buf, { failOn: 'none' }).metadata();
  const { w, h } = orientedSize(meta);
  if (!w || !h) return { url: original, converted: false };
  return instagramJpeg(image, instagramStoryTarget(w, h), 'inside');
}

/** Best-effort cleanup of converted images after the network has them. */
export async function removeScratch(keys: (string | undefined)[]): Promise<void> {
  for (const key of keys) {
    if (!key) continue;
    await r2Remove(key).catch(() => {});
  }
}

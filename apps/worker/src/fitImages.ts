/**
 * Publish-time image shrinking, so any image up to the 5 GB upload ceiling
 * can go to any network. Before a target publishes, each image over that network's limit is
 * re-encoded to a JPEG that fits, stored as a scratch object, and swapped
 * into the bundle in place of the original. The original is never changed.
 * The caller deletes the scratch objects once the publish is over.
 *
 * Big originals stream to a temp file first, so a huge image never sits in
 * the Node heap; libvips decodes from disk.
 */
import { randomUUID } from 'node:crypto';
import { createWriteStream, promises as fsp } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import sharp from 'sharp';
import { storageHeadSize, storageRemove, storageStream, storageUpload } from './rest';
import { info } from './logger';
import { formatBytes } from './mediaLimits';

const MB = 1024 * 1024;
const BUCKET = 'post-media';

/** Image size each network accepts (bytes). Tighter than or equal to the
 *  networks' own published limits, so a fitted image always goes through. */
export const IMAGE_PLATFORM_MAX_BYTES: Record<string, number> = {
  x: 5 * MB,
  facebook: 4 * MB,
  instagram: 8 * MB,
  threads: 8 * MB,
  linkedin: 8 * MB,
  bluesky: 8 * MB, // bsky.ts then brings it under Bluesky's 1 MB blob limit
  mastodon: 8 * MB,
  discord: 8 * MB,
  telegram: 5 * MB,
  gmb: 5 * MB,
  tiktok: 20 * MB,
  tiktok_business: 20 * MB,
  pinterest: 20 * MB,
};
/** Everything else (WordPress, Ghost, Dev.to, Hashnode, VK...). */
export const DEFAULT_IMAGE_MAX_BYTES = 10 * MB;

export function imageCapFor(provider: string): number {
  return IMAGE_PLATFORM_MAX_BYTES[provider] ?? DEFAULT_IMAGE_MAX_BYTES;
}

/** Long edge and JPEG quality to try, best first, until the file fits. */
export const FIT_LADDER: readonly { edge: number; quality: number }[] = [
  { edge: 4096, quality: 88 },
  { edge: 4096, quality: 78 },
  { edge: 3072, quality: 78 },
  { edge: 2048, quality: 76 },
  { edge: 1600, quality: 72 },
  { edge: 1200, quality: 68 },
];

/** Does this image need a smaller copy for this network? */
export function needsFit(provider: string, kind: string, bytes: number | null): boolean {
  return kind === 'image' && bytes !== null && bytes > imageCapFor(provider);
}

interface FitMedia {
  kind: string;
  storage_path: string;
  byte_size: number | null;
  mime_type?: string | null;
}

async function downloadToFile(path: string): Promise<string> {
  const obj = await storageStream(BUCKET, path);
  if (!obj) throw new Error('The image is missing from storage, upload it again.');
  const file = join(tmpdir(), `fit-${randomUUID()}`);
  await pipeline(Readable.fromWeb(obj.body as unknown as WebReadableStream<Uint8Array>), createWriteStream(file));
  return file;
}

async function encodeToFit(file: string, cap: number): Promise<Buffer | null> {
  for (const step of FIT_LADDER) {
    const out = await sharp(file, { failOn: 'none', limitInputPixels: false, sequentialRead: true })
      .rotate()
      .resize({ width: step.edge, height: step.edge, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: step.quality, mozjpeg: true })
      .toBuffer();
    if (out.length <= cap) return out;
  }
  return null;
}

/**
 * Swap every image this network cannot take for a fitted JPEG copy.
 * Returns the media list to publish and the scratch paths to delete after.
 */
export async function fitImagesForTarget<M extends FitMedia>(
  provider: string,
  media: M[],
): Promise<{ media: M[]; scratch: string[] }> {
  const out: M[] = [];
  const scratch: string[] = [];
  try {
    for (const m of media) {
      if (m.kind !== 'image') {
        out.push(m);
        continue;
      }
      const size = m.byte_size ?? (await storageHeadSize(BUCKET, m.storage_path));
      if (!needsFit(provider, m.kind, size)) {
        out.push(m);
        continue;
      }
      const cap = imageCapFor(provider);
      if (/gif/i.test(String(m.mime_type ?? '')) || /\.gif$/i.test(m.storage_path)) {
        throw new Error(`GIF is ${formatBytes(size ?? 0)} and ${provider} takes up to ${formatBytes(cap)}. Use a smaller GIF or a video.`);
      }
      const file = await downloadToFile(m.storage_path);
      try {
        const jpg = await encodeToFit(file, cap);
        if (!jpg) throw new Error(`Could not shrink the image under ${provider}'s ${formatBytes(cap)} limit.`);
        const path = `converted/fit-${randomUUID()}.jpg`;
        await storageUpload(BUCKET, path, jpg, 'image/jpeg');
        scratch.push(path);
        info(`${provider}: image ${formatBytes(size ?? 0)} -> ${formatBytes(jpg.length)} to fit ${formatBytes(cap)}`);
        out.push({ ...m, storage_path: path, byte_size: jpg.length, mime_type: 'image/jpeg' });
      } finally {
        await fsp.rm(file, { force: true }).catch(() => {});
      }
    }
  } catch (e) {
    await removeFitted(scratch);
    throw e;
  }
  return { media: out, scratch };
}

/** Best-effort delete of fitted copies once the network has them. */
export async function removeFitted(paths: string[]): Promise<void> {
  for (const p of paths) await storageRemove(BUCKET, p).catch(() => {});
}

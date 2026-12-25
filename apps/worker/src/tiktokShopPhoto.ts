/**
 * One photo the way TikTok Shop takes it: JPG, PNG or WebP, up to 10 MB,
 * between 9:16 and 16:9. A photo that already fits is sent untouched; the
 * rest becomes a JPEG, with black bars when it is too tall or too wide, so
 * nothing is cut off.
 */
import sharp from 'sharp';

export const SHOP_PHOTO_MAX = 10 * 1024 * 1024;
const TALLEST = 9 / 16;
const WIDEST = 16 / 9;
const EDGE = 4096;
const TYPES: Record<string, string> = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

export async function shopPhoto(buf: Buffer): Promise<{ buf: Buffer; type: string }> {
  const meta = await sharp(buf, { failOn: 'none' }).metadata();
  const turned = (meta.orientation ?? 1) >= 5;
  const w = (turned ? meta.height : meta.width) ?? 0;
  const h = (turned ? meta.width : meta.height) ?? 0;
  if (!w || !h) throw new Error('no size');
  const fits = w / h >= TALLEST && w / h <= WIDEST;
  const type = TYPES[meta.format ?? ''];
  if (fits && type && (meta.pages ?? 1) === 1 && (meta.orientation ?? 1) === 1 && buf.length <= SHOP_PHOTO_MAX) return { buf, type };

  for (const [edge, quality] of [[EDGE, 90], [EDGE, 78], [2048, 76]]) {
    const scale = Math.min(1, edge / Math.max(w, h));
    const width = Math.max(1, Math.round(w * scale));
    const height = Math.max(1, Math.round(h * scale));
    const padX = Math.max(0, Math.ceil(height * TALLEST) - width);
    const padY = Math.max(0, Math.ceil(width / WIDEST) - height);
    const out = await sharp(buf, { failOn: 'none' })
      .rotate()
      .resize({ width, height, fit: 'fill' })
      .flatten({ background: '#ffffff' })
      .extend({
        left: Math.floor(padX / 2),
        right: Math.ceil(padX / 2),
        top: Math.floor(padY / 2),
        bottom: Math.ceil(padY / 2),
        background: '#000000',
      })
      .jpeg({ quality, mozjpeg: true })
      .toBuffer();
    if (out.length <= SHOP_PHOTO_MAX) return { buf: out, type: 'image/jpeg' };
  }
  throw new Error('too big');
}

/**
 * Content bank uploads (p183): files are shrunk in the browser before they go
 * to the media library, so the bank costs as little storage as possible.
 *
 *   images  larger than 2048 px on the long edge, or over 1.5 MB, are redrawn
 *           at ≤2048 px as WebP (quality 0.85). Plenty for reference and for
 *           posting; typically 50–80% smaller. GIFs (animation) and SVGs are
 *           left alone, and the original is kept if the WebP isn't smaller.
 *   videos  are uploaded as they are for now (re-encoding needs a server
 *           step; the media library's own limits apply).
 *   text    .txt / .md / .csv / .json files become notes (no storage used).
 */

export const SHRINK_MAX_EDGE = 2048;
/** Over half a megabyte is worth a WebP pass even when the picture is small. */
export const SHRINK_OVER_BYTES = 500 * 1024;
export const SHRINK_QUALITY = 0.85;
export const TEXT_FILE_EXT = ['txt', 'md', 'markdown', 'csv', 'json'] as const;
export const TEXT_FILE_MAX_BYTES = 2 * 1024 * 1024;

export type BankFileKind = 'image' | 'video' | 'text' | 'unsupported';

/** Which path a dropped file takes. */
export function bankFileKind(file: { name: string; type: string }): BankFileKind {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (file.type.startsWith('image/')) return 'image';
  if (file.type.startsWith('video/')) return 'video';
  if ((TEXT_FILE_EXT as readonly string[]).includes(ext) || file.type.startsWith('text/')) return 'text';
  return 'unsupported';
}

/** Size that fits within max×max keeping the aspect ratio (never upscales). */
export function fitWithin(width: number, height: number, max = SHRINK_MAX_EDGE): { width: number; height: number } {
  const long = Math.max(width, height);
  if (long <= max || long <= 0) return { width, height };
  const k = max / long;
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

/** Whether an image is worth redrawing. */
export function shouldShrink(file: { type: string; size: number }, width: number, height: number): boolean {
  if (!/^image\/(jpeg|png|webp|bmp|heic|heif|avif)$/i.test(file.type)) return false;
  return Math.max(width, height) > SHRINK_MAX_EDGE || file.size > SHRINK_OVER_BYTES;
}

/** Shrink an image in the browser; returns the original when that isn't smaller. */
export async function shrinkImage(file: File): Promise<{ file: File; saved: number }> {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return { file, saved: 0 };
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(file);
  } catch {
    return { file, saved: 0 };
  }
  try {
    if (!shouldShrink(file, bmp.width, bmp.height)) return { file, saved: 0 };
    const size = fitWithin(bmp.width, bmp.height);
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return { file, saved: 0 };
    ctx.drawImage(bmp, 0, 0, size.width, size.height);
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/webp', SHRINK_QUALITY));
    if (!blob || blob.type !== 'image/webp' || blob.size >= file.size) return { file, saved: 0 };
    const name = file.name.replace(/\.[^.]+$/, '') + '.webp';
    return { file: new File([blob], name, { type: 'image/webp' }), saved: file.size - blob.size };
  } finally {
    bmp.close();
  }
}

/** A text file's contents for a note (trimmed to the note size limit). */
export async function readTextFile(file: File, maxChars: number): Promise<string> {
  if (file.size > TEXT_FILE_MAX_BYTES) throw new Error(`${file.name} is over 2 MB. Paste the parts you need into a note instead.`);
  return (await file.text()).slice(0, maxChars);
}

/** "2.4 MB" */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

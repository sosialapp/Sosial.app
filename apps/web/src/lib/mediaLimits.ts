/**
 * Product media rules, the single source of truth shared by the composer UI
 * (warnings) and the upload path. The worker re-checks these per platform at
 * publish time; the edge `media` function enforces the upload-time ceilings.
 */

/** Images: up to 5 GB. The worker shrinks an image that is over
 *  a network's own limit at publish time (apps/worker/src/fitImages.ts). */
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024 * 1024;

/** Video upload ceiling, the YouTube limit, also the hard R2 object ceiling. */
export const VIDEO_MAX_BYTES = 10 * 1024 * 1024 * 1024;

const MB = 1024 * 1024;
const GB = 1024 * MB;

/** YouTube: ≤10 GB AND ≤4 hours. */
export const YOUTUBE_MAX_BYTES = 10 * GB;
export const YOUTUBE_MAX_DURATION_MS = 4 * 60 * 60 * 1000;

/** Per-platform video ceilings (PAYG matches Zernio's published limits). */
export const VIDEO_PLATFORM_MAX_BYTES: Record<string, number> = {
  youtube: 10 * GB,
  linkedin: 5 * GB,
  facebook: 4 * GB,
  tiktok: 4 * GB,
  tiktok_business: 4 * GB,
  pinterest: 2 * GB,
  threads: 1 * GB,
  instagram: 300 * MB,
  telegram: 50 * MB,
  x: 512 * MB,
};
const DEFAULT_VIDEO_MAX_BYTES = 1 * GB;

/** Providers that accept images. */
export const IMAGE_PROVIDERS = [
  'facebook',
  'instagram',
  'threads',
  'tiktok',
  'tiktok_business',
  'x',
  'bluesky',
  'linkedin',
  'mastodon',
  'pinterest',
  'telegram',
  'discord',
  'wordpress',
  'devto',
  'hashnode',
  'ghost',
  'gmb',
  'substack',
] as const;

/** Providers that accept video. */
export const VIDEO_PROVIDERS = [
  'facebook',
  'instagram',
  'threads',
  'tiktok',
  'tiktok_business',
  'x',
  'bluesky',
  'linkedin',
  'mastodon',
  'pinterest',
  'youtube',
  'telegram',
  'discord',
  'wordpress',
  'ghost',
  'substack',
] as const;

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 MB';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  const rounded = v >= 10 || i <= 1 ? Math.round(v) : Math.round(v * 10) / 10;
  return `${rounded} ${units[i]}`;
}

export interface MediaFile {
  name: string;
  size: number;
  kind: 'image' | 'video';
  durationMs?: number | null;
}

/**
 * Pre-upload validation for a single file. Returns an error message when the
 * file can't be uploaded at all, or null when it's fine for the bucket.
 */
export function validateUpload(f: MediaFile): string | null {
  if (f.size <= 0) return `${f.name} looks empty.`;
  if (f.kind === 'image' && f.size > IMAGE_MAX_BYTES) {
    return `${f.name} is ${formatBytes(f.size)}, images can be up to 5 GB.`;
  }
  if (f.kind === 'video' && f.size > VIDEO_MAX_BYTES) {
    return `${f.name} is ${formatBytes(f.size)}, videos can be up to 10 GB.`;
  }
  return null;
}

/**
 * Per-platform warnings for a set of targets. Non-blocking: the post still
 * saves, but the listed channels won't receive this file at publish time.
 */
export function targetWarnings(files: MediaFile[], providers: string[]): string[] {
  const out: string[] = [];
  for (const p of providers) {
    for (const f of files) {
      if (f.kind === 'video') {
        if (!VIDEO_PROVIDERS.includes(p as (typeof VIDEO_PROVIDERS)[number])) continue;
        const cap = VIDEO_PLATFORM_MAX_BYTES[p] ?? DEFAULT_VIDEO_MAX_BYTES;
        if (p === 'youtube') {
          if (f.size > cap) out.push(`${f.name} is over YouTube's 10 GB limit.`);
          else if (f.durationMs && f.durationMs > YOUTUBE_MAX_DURATION_MS) {
            out.push(`${f.name} is longer than YouTube's 4-hour limit.`);
          }
        } else if (f.size > cap) {
          out.push(`${f.name} is over ${formatBytes(cap)}, too big for ${p}.`);
        }
      }
    }
  }
  return [...new Set(out)];
}

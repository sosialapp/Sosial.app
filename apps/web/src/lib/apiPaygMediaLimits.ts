/**
 * API media limits: images up to 50 MB (shrunk per network at publish) and per-platform video caps, with videos up to 10 GB.
 * Pure so docs, route validation and tests share the same numbers.
 */

const MB = 1024 * 1024;
const GB = 1024 * MB;

/** Image upload ceiling: well above any network limit (the worker shrinks images per
 *  network at publish), low enough that uploads can not be used as cheap storage. */
export const PAYG_IMAGE_MAX_BYTES = 50 * MB;
/** Video upload ceiling: the 10 GB YouTube limit. */
export const PAYG_VIDEO_MAX_BYTES = 10 * GB;
/** Documents go to Telegram only, which takes 50 MB from a bot. */
export const PAYG_DOCUMENT_MAX_BYTES = 50 * MB;
/** Instagram Stories are lower than Reels/feed video. */
export const PAYG_INSTAGRAM_STORY_MAX_BYTES = 100 * MB;

/** Per-provider video ceilings for the networks PAYG can publish to. */
export const PAYG_VIDEO_PLATFORM_MAX_BYTES: Record<string, number> = {
  youtube: 10 * GB,
  linkedin: 5 * GB,
  facebook: 4 * GB,
  tiktok: 4 * GB,
  tiktok_business: 4 * GB,
  pinterest: 2 * GB,
  threads: 1 * GB,
  x: 512 * MB,
  instagram: 300 * MB,
  telegram: 50 * MB,
  // Discord's default per file; servers with boosts take more.
  discord: 20 * MB,
};

export function formatPaygBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  if (bytes >= GB) {
    const gb = bytes / GB;
    return `${Number.isInteger(gb) ? gb : Number(gb.toFixed(1))} GB`;
  }
  return `${Math.max(1, Math.round(bytes / MB))} MB`;
}

/** Video size ceiling for one target, accounting for Instagram Stories. */
export function paygVideoCapBytes(provider: string, format?: string | null): number {
  if (provider === 'instagram' && /story/i.test(String(format ?? ''))) {
    return PAYG_INSTAGRAM_STORY_MAX_BYTES;
  }
  return PAYG_VIDEO_PLATFORM_MAX_BYTES[provider] ?? 1 * GB;
}

/** Why a single materialized media file is too large for one target, or null. */
export function paygMediaSizeError(
  provider: string,
  kind: 'image' | 'video' | 'document',
  bytes: number,
  format?: string | null,
): string | null {
  if (kind === 'document') {
    return bytes > PAYG_DOCUMENT_MAX_BYTES
      ? `Document is ${formatPaygBytes(bytes)} and ${provider} allows up to ${formatPaygBytes(PAYG_DOCUMENT_MAX_BYTES)}.`
      : null;
  }
  if (kind === 'image') {
    if (bytes > PAYG_IMAGE_MAX_BYTES) {
      return `Image is ${formatPaygBytes(bytes)} and ${provider} allows up to ${formatPaygBytes(PAYG_IMAGE_MAX_BYTES)}.`;
    }
    return null;
  }
  const cap = paygVideoCapBytes(provider, format);
  if (bytes > cap) {
    const story = provider === 'instagram' && /story/i.test(String(format ?? ''));
    return `Video is ${formatPaygBytes(bytes)} and ${provider}${story ? ' stories' : ''} allows up to ${formatPaygBytes(cap)}.`;
  }
  return null;
}

/**
 * The cover of a TikTok post, one set of rules for the REST API, the MCP
 * tools and the pay as you go API. Stored on the TikTok targets' options:
 *   ttCoverMs     a moment of the video, in ms (every TikTok connection)
 *   ttCoverUrl    a link to an own picture (tiktok_business only)
 *   ttCoverPath   an own picture uploaded in the app (tiktok_business only)
 *   ttCoverIndex  which photo leads a photo post, from 0
 * TikTok takes a cover only while a post is being published. No API of theirs
 * changes it afterwards.
 */

/** The worker stays this far from the end of the video.
 *  KEEP IN STEP with apps/worker/src/tiktokCover.ts and src/utils/covers.ts. */
export const COVER_END_GAP_MS = 250;
/** TikTok takes no video longer than an hour. */
export const COVER_MAX_MS = 60 * 60_000;
export const COVER_MAX_PHOTO = 34;

const COVER_KEYS = ['ttCoverMs', 'ttCoverUrl', 'ttCoverPath', 'ttCoverIndex'] as const;

export interface TiktokCover {
  at_ms?: number;
  image_url?: string;
  photo_index?: number;
}

export const isTikTok = (provider: string): boolean => provider === 'tiktok' || provider === 'tiktok_business';

const whole = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max;

/** Is this a web link a picture could sit behind? */
export function isWebLink(v: unknown): v is string {
  return typeof v === 'string' && v.length <= 2048 && /^https?:\/\//i.test(v) && URL.canParse(v);
}

/** Read `tiktok_cover` from a request. null = back to TikTok's own first frame. */
export function parseTiktokCover(raw: unknown): { cover: TiktokCover | null } | { error: string } {
  if (raw === null) return { cover: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { error: '`tiktok_cover` must be an object with at_ms, image_url or photo_index.' };
  const given = Object.entries(raw as Record<string, unknown>).filter(([, v]) => v !== undefined);
  const odd = given.find(([k]) => !['at_ms', 'image_url', 'photo_index'].includes(k));
  if (odd) return { error: `\`tiktok_cover.${odd[0]}\` is not known. Use at_ms, image_url or photo_index.` };
  if (given.length !== 1) return { error: '`tiktok_cover` takes exactly one of at_ms, image_url or photo_index.' };
  const [key, value] = given[0];
  if (key === 'at_ms' && !whole(value, COVER_MAX_MS)) return { error: `\`tiktok_cover.at_ms\` must be a whole number from 0 to ${COVER_MAX_MS}, in milliseconds.` };
  if (key === 'photo_index' && !whole(value, COVER_MAX_PHOTO)) return { error: `\`tiktok_cover.photo_index\` must be a whole number from 0 to ${COVER_MAX_PHOTO}.` };
  if (key === 'image_url' && !isWebLink(value)) return { error: '`tiktok_cover.image_url` must be a public http(s) link to a JPEG, PNG or WebP picture.' };
  return { cover: { [key]: value } };
}

export interface CoverTarget {
  provider: string;
  options?: Record<string, unknown> | null;
}
export interface CoverMedia {
  kind: string;
  duration_ms?: number | null;
}

/** Why this cover can't go on this post, or null when it can. */
export function tiktokCoverProblem(cover: TiktokCover | null, targets: CoverTarget[], media: CoverMedia[]): string | null {
  const tiktok = targets.filter((t) => isTikTok(t.provider));
  if (!tiktok.length) return '`tiktok_cover` needs a TikTok channel on the post.';
  if (!cover) return null;
  const video = media.find((m) => m.kind === 'video');
  const photos = media.filter((m) => m.kind === 'image').length;
  if (cover.photo_index !== undefined) {
    if (video) return '`tiktok_cover.photo_index` is for photo posts. For a video use at_ms or image_url.';
    if (!photos) return '`tiktok_cover.photo_index` needs photos on the post.';
    return cover.photo_index < photos ? null : `\`tiktok_cover.photo_index\` is ${cover.photo_index}, but the post has ${photos} photo${photos === 1 ? '' : 's'}, counted from 0.`;
  }
  if (!video) return '`tiktok_cover.at_ms` and `image_url` need a video on the post.' + (photos ? ' For photos use photo_index.' : '');
  if (cover.at_ms !== undefined) {
    const length = video.duration_ms ?? 0;
    return length > 0 && cover.at_ms >= length ? `\`tiktok_cover.at_ms\` is ${cover.at_ms}, but the video is ${length} ms long.` : null;
  }
  if (tiktok.some((t) => t.provider !== 'tiktok_business')) {
    return 'TikTok takes an own cover picture only on tiktok_business connections. Use at_ms for this account, or connect it as tiktok_business.';
  }
  if (tiktok.some((t) => t.options?.ttShop)) return 'TikTok takes no own cover picture on a video with a shop link. Use at_ms.';
  return null;
}

const SETTING_KEYS = {
  at_ms: ['video_cover_timestamp_ms', 'videoCoverTimestampMs'],
  image_url: ['video_cover_image_url', 'videoCoverImageUrl'],
  photo_index: ['photo_cover_index', 'photoCoverIndex'],
} as const;

/**
 * The cover inside the pay as you go API's `tiktokSettings` (TikTok's own
 * names), when a saved post is changed. Only the cover can change there.
 */
export function parseCoverSettings(raw: unknown): { cover: TiktokCover | null } | { error: string } {
  const only = 'On a saved post `tiktokSettings` can change the cover only: send exactly one of video_cover_timestamp_ms, video_cover_image_url or photo_cover_index, or null to go back to the first frame.';
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { error: only };
  const given = Object.entries(raw as Record<string, unknown>).filter(([, v]) => v !== undefined);
  const key = (Object.keys(SETTING_KEYS) as (keyof TiktokCover)[]).find((k) => (SETTING_KEYS[k] as readonly string[]).includes(given[0]?.[0] ?? ''));
  if (given.length !== 1 || !key) return { error: only };
  const value = given[0][1];
  if (value === null) return { cover: null };
  const parsed = parseTiktokCover({ [key]: value });
  return 'error' in parsed ? { error: inSettingNames(parsed.error) } : parsed;
}

/** The same message with the names `tiktokSettings` uses. */
export function inSettingNames(message: string): string {
  let out = message.replaceAll('tiktok_cover.', 'tiktokSettings.').replaceAll('`tiktok_cover`', '`tiktokSettings`');
  for (const k of Object.keys(SETTING_KEYS) as (keyof TiktokCover)[]) out = out.replace(new RegExp(`\\b${k}\\b`, 'g'), SETTING_KEYS[k][0]);
  return out;
}

/** The saved cover in `tiktokSettings` names, or null. */
export function coverSettings(options: Record<string, unknown> | null | undefined): Record<string, unknown> | null {
  const c = coverOf(options);
  if (!c) return null;
  if (c.uploaded_image) return { video_cover_uploaded: true };
  const key = (Object.keys(SETTING_KEYS) as (keyof TiktokCover)[]).find((k) => c[k] !== undefined)!;
  return { [SETTING_KEYS[key][0]]: c[key] };
}

/** The target options for a cover. */
export function coverOptions(cover: TiktokCover): Record<string, unknown> {
  return {
    ...(cover.at_ms !== undefined ? { ttCoverMs: cover.at_ms } : {}),
    ...(cover.image_url !== undefined ? { ttCoverUrl: cover.image_url } : {}),
    ...(cover.photo_index !== undefined ? { ttCoverIndex: cover.photo_index } : {}),
  };
}

/** Swap the cover inside saved options; every other option stays as it is. */
export function withCover(options: Record<string, unknown> | null | undefined, cover: TiktokCover | null): Record<string, unknown> {
  const rest = { ...(options ?? {}) };
  for (const k of COVER_KEYS) delete rest[k];
  return { ...rest, ...(cover ? coverOptions(cover) : {}) };
}

/** The cover saved on a target, the way the API shows it. null = TikTok's first frame. */
export function coverOf(options: Record<string, unknown> | null | undefined): (TiktokCover & { uploaded_image?: true }) | null {
  const o = options ?? {};
  // Same order as the worker: an own picture wins over a moment.
  if (o.ttCoverPath) return { uploaded_image: true };
  if (typeof o.ttCoverUrl === 'string' && o.ttCoverUrl) return { image_url: o.ttCoverUrl };
  if (typeof o.ttCoverMs === 'number') return { at_ms: o.ttCoverMs };
  if (typeof o.ttCoverIndex === 'number') return { photo_index: o.ttCoverIndex };
  return null;
}

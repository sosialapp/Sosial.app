/**
 * The covers picked in the web composer, and how they are stored on each
 * network's target options. Same keys as the phone app (src/utils/covers.ts,
 * src/utils/cloudPosts.ts) and the worker.
 */

/** A cover picture: picked now (file), or kept from the saved post (path or link). */
export interface CoverPicture {
  /** What the composer shows. Empty until a stored picture has its preview link. */
  url: string;
  file?: File;
  /** Where the picture is stored (post-media). */
  path?: string;
  /** A customer's own link, on posts made through the API. */
  link?: string;
}

export interface WebCovers {
  youtube?: CoverPicture;
  instagram?: CoverPicture;
  /** TikTok video: an own picture. Business connections only, it wins over the moment there. */
  tiktok?: CoverPicture;
  /** TikTok video: the frame, in ms from the start. */
  tiktokAtMs?: number;
  /** TikTok photo post: which photo is the cover (0-based). */
  tiktokIndex?: number;
}

export type PicturePlatform = 'youtube' | 'instagram' | 'tiktok';
export const PICTURE_PLATFORMS = ['youtube', 'instagram', 'tiktok'] as const;

type Options = Record<string, unknown> | null | undefined;

/** The covers saved on a post, so editing it starts from them. */
export function coversOfTargets(targets: { provider: string; options?: Options }[]): WebCovers {
  const out: WebCovers = {};
  const text = (v: unknown) => (typeof v === 'string' ? v : '');
  const picture = (path: unknown, link: unknown): CoverPicture | undefined =>
    text(path) ? { url: '', path: text(path) } : text(link) ? { url: text(link), link: text(link) } : undefined;
  for (const { provider, options } of targets) {
    const o = options ?? {};
    if (provider === 'youtube' || provider === 'instagram') out[provider] ??= picture(o.cover_path, o.cover_url);
    if (provider !== 'tiktok' && provider !== 'tiktok_business') continue;
    if (provider === 'tiktok_business') out.tiktok ??= picture(o.ttCoverPath, o.ttCoverUrl);
    if (typeof o.ttCoverMs === 'number') out.tiktokAtMs ??= o.ttCoverMs;
    if (typeof o.ttCoverIndex === 'number') out.tiktokIndex ??= o.ttCoverIndex;
  }
  for (const k of Object.keys(out) as (keyof WebCovers)[]) if (out[k] === undefined) delete out[k];
  return out;
}

/**
 * Upload the new pictures and fold every cover into the per-network target
 * options the worker reads. A failed upload throws: the user picked it, so
 * posting without it silently would be a surprise.
 */
export async function coverTargetOptions(
  covers: WebCovers,
  providers: Set<string>,
  upload: (file: File) => Promise<string>,
): Promise<Record<string, Record<string, unknown>>> {
  const out: Record<string, Record<string, unknown>> = {};
  const stored = async (c: CoverPicture, pathKey: string, linkKey: string) => {
    if (c.file) return { [pathKey]: await upload(c.file) };
    return c.path ? { [pathKey]: c.path } : c.link ? { [linkKey]: c.link } : null;
  };
  for (const p of ['youtube', 'instagram'] as const) {
    const saved = covers[p] && providers.has(p) ? await stored(covers[p], 'cover_path', 'cover_url') : null;
    if (saved) out[p] = saved;
  }
  const moment = {
    ...(covers.tiktokAtMs != null ? { ttCoverMs: Math.max(0, Math.round(covers.tiktokAtMs)) } : {}),
    ...(covers.tiktokIndex != null ? { ttCoverIndex: covers.tiktokIndex } : {}),
  };
  if (providers.has('tiktok') && Object.keys(moment).length) out.tiktok = moment;
  if (providers.has('tiktok_business')) {
    const own = covers.tiktok ? await stored(covers.tiktok, 'ttCoverPath', 'ttCoverUrl') : null;
    if (own) out.tiktok_business = own;
    else if (Object.keys(moment).length) out.tiktok_business = { ...moment };
  }
  return out;
}

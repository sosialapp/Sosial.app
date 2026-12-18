import { parseTags } from './mentions';

/**
 * Zernio-compatible input parser for POST /api/payg/v2/posts (and the
 * legacy /api/v1/posts style fields). It turns per-platform options like
 * platformSpecificData, tiktokSettings, facebookSettings, contentType,
 * threadItems and customMedia into Sosial's target format and options.
 *
 * The parser is pure so the route and the tests use the exact same rules.
 */

export class PaygPostInputError extends Error {
  code = 'validation_failed';
  constructor(message: string) {
    super(message);
  }
}

const PLATFORM_TO_PROVIDER: Record<string, string> = {
  instagram: 'instagram',
  facebook: 'facebook',
  threads: 'threads',
  tiktok: 'tiktok',
  x: 'x',
  twitter: 'x',
  youtube: 'youtube',
  linkedin: 'linkedin',
  pinterest: 'pinterest',
};

export function normalizePaygPlatform(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return PLATFORM_TO_PROVIDER[value.trim().toLowerCase()] ?? null;
}

export function paygPlatformName(provider: string): string {
  return provider === 'x' ? 'twitter' : provider;
}

export type PaygMediaType = 'image' | 'video' | 'gif' | 'document';

export interface PaygMediaSpec {
  url: string;
  type?: PaygMediaType;
  altText?: string;
  thumbnail?: string;
  title?: string;
}

export interface PaygTargetSpec {
  index: number;
  provider: string;
  accountId: string;
  caption: string;
  media: PaygMediaSpec[];
  format?: string;
  options: Record<string, unknown>;
  scheduledFor?: string;
}

export interface ParsedPaygPostInput {
  title: string;
  content: string;
  targets: PaygTargetSpec[];
  warnings: string[];
}

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function firstString(o: Obj | null | undefined, keys: string[]): string | undefined {
  if (!o) return undefined;
  for (const k of keys) {
    if (typeof o[k] === 'string' && o[k].trim()) return o[k].trim();
  }
  return undefined;
}

function firstBool(o: Obj | null | undefined, keys: string[]): boolean | undefined {
  if (!o) return undefined;
  for (const k of keys) {
    const v = o[k];
    if (typeof v === 'boolean') return v;
    if (typeof v === 'string') {
      if (/^(true|1|yes|on)$/i.test(v.trim())) return true;
      if (/^(false|0|no|off)$/i.test(v.trim())) return false;
    }
  }
  return undefined;
}

function firstNumber(o: Obj | null | undefined, keys: string[]): number | undefined {
  if (!o) return undefined;
  for (const k of keys) {
    const v = o[k];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.trim() && Number.isFinite(Number(v))) return Number(v);
  }
  return undefined;
}

function hasKey(o: Obj | null | undefined, keys: string[]): boolean {
  return Boolean(o && keys.some((k) => Object.prototype.hasOwnProperty.call(o, k)));
}

function cleanYoutubeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  let total = 0;
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    for (const part of item.split(',')) {
      const tag = part.trim().replace(/^#+/, '').trim();
      if (!tag || tag.length > 100) continue;
      if (out.some((t) => t.toLowerCase() === tag.toLowerCase())) continue;
      if (total + tag.length > 500) return out;
      out.push(tag);
      total += tag.length;
    }
  }
  return out;
}

export function parsePaygMediaList(raw: unknown, field: string): PaygMediaSpec[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new PaygPostInputError(`\`${field}\` must be an array.`);
  const out: PaygMediaSpec[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    let url = '';
    let type: PaygMediaType | undefined;
    let altText: string | undefined;
    let thumbnail: string | undefined;
    let title: string | undefined;
    if (typeof item === 'string') {
      url = item.trim();
    } else if (isObj(item)) {
      url = typeof item.url === 'string' ? item.url.trim() : '';
      if (typeof item.type === 'string' && item.type.trim()) {
        const t = item.type.trim().toLowerCase();
        if (t !== 'image' && t !== 'video' && t !== 'gif' && t !== 'document') {
          throw new PaygPostInputError(`${field}[${i}].type must be image, video, gif or document.`);
        }
        type = t;
      }
      if (typeof item.altText === 'string') altText = item.altText.trim().slice(0, 1500) || undefined;
      if (typeof item.alt_text === 'string') altText = item.alt_text.trim().slice(0, 1500) || undefined;
      if (typeof item.thumbnail === 'string' && item.thumbnail.trim()) thumbnail = item.thumbnail.trim();
      if (typeof item.thumbnailUrl === 'string' && item.thumbnailUrl.trim()) thumbnail = item.thumbnailUrl.trim();
      if (typeof item.thumbnail_url === 'string' && item.thumbnail_url.trim()) thumbnail = item.thumbnail_url.trim();
      if (typeof item.title === 'string' && item.title.trim()) title = item.title.trim().slice(0, 200);
    } else {
      throw new PaygPostInputError(`${field}[${i}] must be a URL string or a media object.`);
    }
    if (!url) continue;
    if (!URL.canParse(url) || !/^https?:\/\//i.test(url)) {
      throw new PaygPostInputError(`${field}[${i}] must be a valid http(s) URL.`);
    }
    if (!type) {
      const ext = (new URL(url).pathname.split('.').pop() ?? '').toLowerCase();
      if (['mp4', 'mov', 'm4v', 'webm'].includes(ext)) type = 'video';
      else if (ext === 'gif') type = 'gif';
      else if (['jpg', 'jpeg', 'png', 'webp', 'heic', 'avif'].includes(ext)) type = 'image';
    }
    if (thumbnail && (!URL.canParse(thumbnail) || !/^https?:\/\//i.test(thumbnail))) {
      throw new PaygPostInputError(`${field}[${i}].thumbnail must be a valid http(s) URL.`);
    }
    out.push({ url, ...(type ? { type } : {}), ...(altText ? { altText } : {}), ...(thumbnail ? { thumbnail } : {}), ...(title ? { title } : {}) });
  }
  return out;
}

/** Parse a date that may carry an offset or be a local wall clock in `timezone`. */
export function parsePaygScheduledFor(raw: string, timezone?: string): string {
  const s = raw.trim();
  if (!s) throw new PaygPostInputError('`scheduledFor` must be an ISO 8601 datetime.');
  const hasOffset = /(Z|[+-]\d{2}:?\d{2})$/i.test(s);
  if (hasOffset) {
    const t = Date.parse(s);
    if (!Number.isFinite(t)) throw new PaygPostInputError('`scheduledFor` must be an ISO 8601 datetime.');
    return new Date(t).toISOString();
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?$/.exec(s);
  if (!m) throw new PaygPostInputError('`scheduledFor` must be an ISO 8601 datetime.');
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const h = Number(m[4] ?? 0);
  const mi = Number(m[5] ?? 0);
  const sec = Number(m[6] ?? 0);
  const ms = Number((m[7] ?? '0').padEnd(3, '0'));
  const wall = Date.UTC(y, mo - 1, d, h, mi, sec, ms);
  if (!Number.isFinite(wall)) throw new PaygPostInputError('`scheduledFor` must be an ISO 8601 datetime.');
  let tz = timezone || 'UTC';
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
  } catch {
    tz = 'UTC';
  }
  const offsetAt = (at: number): number => {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
      })
        .formatToParts(new Date(at))
        .map((x) => [x.type, Number(x.value)]),
    );
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - at;
  };
  const first = wall - offsetAt(wall);
  const utc = wall - offsetAt(first);
  if (!Number.isFinite(utc)) throw new PaygPostInputError('`scheduledFor` must be an ISO 8601 datetime.');
  return new Date(utc).toISOString();
}

const FORMAT_ALIASES: Record<string, Record<string, string>> = {
  facebook: { post: 'post', feed: 'post', reel: 'reel', story: 'story', 'post+story': 'post+story', 'story+post': 'post+story', 'reel+story': 'reel+story', 'story+reel': 'reel+story' },
  instagram: { post: 'post', feed: 'post', reel: 'reel', story: 'story', 'post+story': 'post+story', 'story+post': 'post+story', 'reel+story': 'reel+story', 'story+reel': 'reel+story' },
  threads: { post: 'post', ghost: 'ghost', 'ghost+post': 'ghost', 'post+ghost': 'ghost' },
  tiktok: { video: 'video', photo: 'photo', photo_carousel: 'photo', 'photo-carousel': 'photo', image: 'photo', images: 'photo' },
  youtube: { video: 'video', short: 'short', shorts: 'short' },
};

function normalizeFormat(provider: string, raw: unknown, field: string): string | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  let value = '';
  if (typeof raw === 'string') value = raw.trim().toLowerCase();
  else if (Array.isArray(raw)) value = raw.map((x) => String(x ?? '').trim().toLowerCase()).filter(Boolean).join('+');
  if (!value) return undefined;
  const map = FORMAT_ALIASES[provider];
  if (!map) return value;
  const out = map[value];
  if (!out) {
    throw new PaygPostInputError(`${field} has unsupported value "${String(raw)}" for ${provider}.`);
  }
  return out;
}

function mergeFormats(provider: string, a?: string, b?: string): string | undefined {
  if (!a) return b;
  if (!b || a === b) return a;
  if (provider === 'facebook' || provider === 'instagram') {
    const set = new Set([...a.split('+'), ...b.split('+')]);
    if (set.has('reel')) return set.has('story') ? 'reel+story' : 'reel';
    if (set.has('post')) return set.has('story') ? 'post+story' : 'post';
    if (set.has('story')) return 'story';
  }
  if (provider === 'threads') return a === 'ghost' || b === 'ghost' ? 'ghost' : 'post';
  return a;
}

function parseThreadItems(raw: unknown, prefix: string): { segments: string[]; headMedia?: PaygMediaSpec[]; warning?: string } {
  if (!Array.isArray(raw)) throw new PaygPostInputError(`${prefix} must be an array of thread items.`);
  const segments: string[] = [];
  let headMedia: PaygMediaSpec[] | undefined;
  let laterMedia = false;
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    let text = '';
    if (typeof item === 'string') text = item.trim();
    else if (isObj(item)) {
      text = typeof item.content === 'string' ? item.content.trim()
        : typeof item.text === 'string' ? item.text.trim() : '';
      if (item.mediaItems !== undefined) {
        const media = parsePaygMediaList(item.mediaItems, `${prefix}[${i}].mediaItems`);
        if (i === 0) headMedia = media;
        else if (media.length) laterMedia = true;
      }
    }
    if (text) segments.push(text);
  }
  if (!segments.length) throw new PaygPostInputError(`${prefix} needs at least one item with content.`);
  return {
    segments,
    ...(headMedia ? { headMedia } : {}),
    ...(laterMedia ? { warning: 'Media on later thread items is not supported by Sosial yet; only the first item carries media.' } : {}),
  };
}

interface MapResult {
  format?: string;
  options: Record<string, unknown>;
  captionOverride?: string;
  mediaOverride?: PaygMediaSpec[];
  warnings: string[];
}

interface MapContext {
  index: number;
  provider: string;
  psd: Obj;
  targetMedia: PaygMediaSpec[];
  rootTikTokSettings?: unknown;
  rootFacebookSettings?: unknown;
  rootTags: string[];
  hasExplicitMedia: boolean;
}

function mapPlatformSpecificData(ctx: MapContext): MapResult {
  const { provider, psd, index } = ctx;
  const prefix = `platforms[${index}].platformSpecificData`;
  const warnings: string[] = [];
  const options: Record<string, unknown> = {};
  const consumed = new Set<string>();
  let format: string | undefined;
  let captionOverride: string | undefined;
  let mediaOverride: PaygMediaSpec[] | undefined;
  const take = (...keys: string[]) => keys.forEach((k) => consumed.add(k));
  const warnIgnore = (key: string) => warnings.push(`Ignored ${prefix}.${key} for ${provider}: Sosial does not support that option yet.`);

  const copyNative = (keys: string[]) => {
    for (const k of keys) {
      if (Object.prototype.hasOwnProperty.call(psd, k)) {
        options[k] = psd[k];
        consumed.add(k);
      }
    }
  };

  if (provider === 'facebook' || provider === 'instagram') {
    const raw = psd.contentType ?? psd.content_type ?? psd.format ?? psd.postType ?? psd.post_type;
    take('contentType', 'content_type', 'format', 'postType', 'post_type');
    if (raw !== undefined) {
      const normalized = normalizeFormat(provider, raw, `${prefix}.contentType`);
      if (normalized) format = normalized;
    }
    copyNative(['cover_url']);
    const cover = firstString(psd, ['coverImageUrl', 'cover_image_url']);
    take('coverImageUrl', 'cover_image_url');
    if (cover) options.cover_url = cover;
    const shareToFeed = firstBool(psd, ['shareToFeed', 'share_to_feed']);
    take('shareToFeed', 'share_to_feed');
    if (shareToFeed !== undefined) options.igShareToFeed = shareToFeed;
    const userTags = psd.userTags ?? psd.user_tags ?? psd.tags;
    take('userTags', 'user_tags');
    if (userTags !== undefined && provider === 'instagram') {
      const tags = parseTags(userTags);
      if (tags.length) options.tags = tags;
    }
    if (provider === 'facebook') {
      const title = firstString(psd, ['title']);
      take('title');
      if (title) warnIgnore('title');
      const merged = {
        ...(isObj(ctx.rootFacebookSettings) ? ctx.rootFacebookSettings : {}),
        ...(isObj(psd.facebookSettings) ? psd.facebookSettings : {}),
        ...(isObj(psd.facebook_settings) ? psd.facebook_settings : {}),
      };
      take('facebookSettings', 'facebook_settings');
      for (const k of Object.keys(merged)) {
        if (k === 'draft' || k === 'carouselCards' || k === 'carouselLink' || k === 'textFormatPresetId' || k === 'carousel_cards' || k === 'carousel_link' || k === 'text_format_preset_id') {
          warnings.push(`Ignored ${prefix}.facebookSettings.${k}: Sosial does not support that Facebook option yet.`);
        }
      }
      for (const k of ['collaborators', 'isAiGenerated', 'is_ai_generated', 'firstComment', 'first_comment', 'pageId', 'page_id', 'albumId', 'album_id', 'geoRestriction', 'geo_restriction']) {
        if (Object.prototype.hasOwnProperty.call(psd, k)) warnIgnore(k);
        consumed.add(k);
      }
    } else {
      for (const k of ['collaborators', 'isAiGenerated', 'is_ai_generated', 'firstComment', 'first_comment', 'geoRestriction', 'geo_restriction', 'audioConfiguration', 'audio_configuration']) {
        if (Object.prototype.hasOwnProperty.call(psd, k)) warnIgnore(k);
        consumed.add(k);
      }
    }
  } else if (provider === 'threads') {
    const raw = psd.contentType ?? psd.content_type ?? psd.format ?? psd.postType ?? psd.post_type;
    take('contentType', 'content_type', 'format', 'postType', 'post_type');
    if (raw !== undefined) {
      const normalized = normalizeFormat('threads', raw, `${prefix}.contentType`);
      if (normalized) format = normalized;
    }
    const topic = firstString(psd, ['topic_tag', 'topicTag', 'threadsTopic']);
    take('topic_tag', 'topicTag', 'threadsTopic');
    if (topic) options.threadsTopic = topic.replace(/^[#\s]+/, '').replace(/[.&]/g, '').trim().slice(0, 50);
    copyNative(['thread']);
    const threadItems = psd.threadItems ?? psd.thread_items;
    take('threadItems', 'thread_items');
    if (threadItems !== undefined) {
      const parsed = parseThreadItems(threadItems, `${prefix}.threadItems`);
      options.thread = parsed.segments;
      captionOverride = parsed.segments[0];
      if (parsed.headMedia && !ctx.hasExplicitMedia && !ctx.targetMedia.length) mediaOverride = parsed.headMedia;
      if (parsed.warning) warnings.push(parsed.warning);
    }
    if (hasKey(psd, ['firstComment', 'first_comment'])) warnIgnore('firstComment');
    take('firstComment', 'first_comment');
  } else if (provider === 'x') {
    copyNative(['thread']);
    const threadItems = psd.threadItems ?? psd.thread_items;
    take('threadItems', 'thread_items');
    if (threadItems !== undefined) {
      const parsed = parseThreadItems(threadItems, `${prefix}.threadItems`);
      options.thread = parsed.segments;
      captionOverride = parsed.segments[0];
      if (parsed.headMedia && !ctx.hasExplicitMedia && !ctx.targetMedia.length) mediaOverride = parsed.headMedia;
      if (parsed.warning) warnings.push(parsed.warning);
    }
    for (const k of ['replyToTweetId', 'reply_to_tweet_id', 'quoteTweetId', 'quote_tweet_id', 'poll', 'article']) {
      if (Object.prototype.hasOwnProperty.call(psd, k)) warnIgnore(k);
      consumed.add(k);
    }
  } else if (provider === 'linkedin') {
    copyNative(['linkUrl', 'linkTitle', 'linkDescription']);
    const link = firstString(psd, ['linkUrl', 'link_url', 'link', 'url']);
    take('linkUrl', 'link_url', 'link', 'url');
    if (link) options.linkUrl = link;
    const linkTitle = firstString(psd, ['linkTitle', 'link_title']);
    take('linkTitle', 'link_title');
    if (linkTitle) options.linkTitle = linkTitle;
    const linkDescription = firstString(psd, ['linkDescription', 'link_description']);
    take('linkDescription', 'link_description');
    if (linkDescription) options.linkDescription = linkDescription;
    for (const k of ['firstComment', 'first_comment', 'poll', 'reshareUrl', 'reshare_url', 'organizationUrn', 'organization_urn', 'geoRestriction', 'geo_restriction', 'disableLinkPreview', 'disable_link_preview', 'documentTitle', 'document_title']) {
      if (Object.prototype.hasOwnProperty.call(psd, k)) warnIgnore(k);
      consumed.add(k);
    }
  } else if (provider === 'youtube') {
    copyNative(['ytPrivacy', 'ytTitle', 'ytCategoryId', 'ytMadeForKids', 'ytTags', 'cover_url']);
    const title = firstString(psd, ['title']);
    take('title');
    if (title) options.ytTitle = title.slice(0, 100);
    const visibility = firstString(psd, ['visibility', 'privacy', 'privacyStatus', 'privacy_status']);
    take('visibility', 'privacy', 'privacyStatus', 'privacy_status');
    if (visibility) {
      const p = visibility.toLowerCase();
      if (p !== 'public' && p !== 'private' && p !== 'unlisted') {
        throw new PaygPostInputError(`${prefix}.visibility must be public, private or unlisted.`);
      }
      options.ytPrivacy = p;
    }
    const categoryId = firstString(psd, ['categoryId', 'category_id']);
    take('categoryId', 'category_id');
    if (categoryId) options.ytCategoryId = categoryId.replace(/[^0-9]/g, '') || categoryId;
    const madeForKids = firstBool(psd, ['madeForKids', 'made_for_kids']);
    take('madeForKids', 'made_for_kids');
    if (madeForKids !== undefined) options.ytMadeForKids = madeForKids;
    const synthetic = firstBool(psd, ['containsSyntheticMedia', 'contains_synthetic_media']);
    take('containsSyntheticMedia', 'contains_synthetic_media');
    if (synthetic !== undefined) options.ytContainsSyntheticMedia = synthetic;
    const cover = firstString(psd, ['coverImageUrl', 'cover_image_url']);
    take('coverImageUrl', 'cover_image_url');
    if (cover) options.cover_url = cover;
    if (ctx.rootTags.length) options.ytTags = ctx.rootTags;
    const psdTags = psd.tags;
    take('tags');
    if (psdTags !== undefined) {
      const cleaned = cleanYoutubeTags(psdTags);
      if (cleaned.length) options.ytTags = cleaned;
    }
    for (const k of ['playlistId', 'playlist_id', 'firstComment', 'first_comment', 'defaultLanguage', 'default_language', 'localizations']) {
      if (Object.prototype.hasOwnProperty.call(psd, k)) warnIgnore(k);
      consumed.add(k);
    }
  } else if (provider === 'tiktok') {
    copyNative(['ttPrivacy', 'ttDisableComment', 'ttDisableDuet', 'ttDisableStitch', 'ttBrandOrganic', 'ttBrandContent', 'ttCoverMs', 'ttCoverIndex', 'ttDescription']);
    const rootSettings = isObj(ctx.rootTikTokSettings) ? ctx.rootTikTokSettings : {};
    const entrySettings = isObj(psd.tiktokSettings)
      ? psd.tiktokSettings
      : isObj(psd.tiktok_settings) ? psd.tiktok_settings : {};
    take('tiktokSettings', 'tiktok_settings');
    const s = (keys: string[]) => firstString(psd, keys) ?? firstString(entrySettings, keys) ?? firstString(rootSettings, keys);
    const b = (keys: string[]) => firstBool(psd, keys) ?? firstBool(entrySettings, keys) ?? firstBool(rootSettings, keys);
    const num = (keys: string[]) => firstNumber(psd, keys) ?? firstNumber(entrySettings, keys) ?? firstNumber(rootSettings, keys);

    // Consume flat key variants explicitly; nested keys live inside the
    // tiktokSettings object already consumed above.
    take(
      'privacy_level', 'privacyLevel', 'allow_comment', 'allowComment', 'allow_duet', 'allowDuet',
      'allow_stitch', 'allowStitch', 'content_preview_confirmed', 'contentPreviewConfirmed',
      'express_consent_given', 'expressConsentGiven', 'brand_organic', 'brandOrganic',
      'is_brand_organic_post', 'isBrandOrganicPost', 'brand_content', 'brandContent',
      'brandPartnerPromote', 'brand_partner_promote', 'commercialContentType', 'commercial_content_type',
      'video_cover_timestamp_ms', 'videoCoverTimestampMs', 'video_cover_image_url', 'videoCoverImageUrl',
      'photo_cover_index', 'photoCoverIndex', 'media_type', 'mediaType', 'description',
      'auto_add_music', 'autoAddMusic', 'draft', 'isDraft',
    );
    const privacy = s(['privacy_level', 'privacyLevel']);
    if (privacy) options.ttPrivacy = privacy;
    const allowComment = b(['allow_comment', 'allowComment']);
    if (allowComment !== undefined) options.ttDisableComment = !allowComment;
    const allowDuet = b(['allow_duet', 'allowDuet']);
    if (allowDuet !== undefined) options.ttDisableDuet = !allowDuet;
    const allowStitch = b(['allow_stitch', 'allowStitch']);
    if (allowStitch !== undefined) options.ttDisableStitch = !allowStitch;
    const brandOrganic = b(['brand_organic', 'brandOrganic', 'is_brand_organic_post', 'isBrandOrganicPost']);
    if (brandOrganic !== undefined) options.ttBrandOrganic = brandOrganic;
    let brandContent = b(['brand_content', 'brandContent', 'brandPartnerPromote', 'brand_partner_promote']);
    const commercial = s(['commercialContentType', 'commercial_content_type'])?.toLowerCase();
    if (commercial) {
      if (commercial === 'brand_organic') options.ttBrandOrganic = true;
      if (commercial === 'brand_content') brandContent = true;
      if (commercial === 'none') {
        if (options.ttBrandOrganic === undefined) options.ttBrandOrganic = false;
        if (brandContent === undefined) brandContent = false;
      }
    }
    if (brandContent !== undefined) options.ttBrandContent = brandContent;
    const coverMs = num(['video_cover_timestamp_ms', 'videoCoverTimestampMs']);
    if (coverMs !== undefined) options.ttCoverMs = coverMs;
    const coverIndex = num(['photo_cover_index', 'photoCoverIndex']);
    if (coverIndex !== undefined) options.ttCoverIndex = coverIndex;
    const description = s(['description']);
    if (description) options.ttDescription = description.slice(0, 4000);
    const mediaType = s(['media_type', 'mediaType']);
    if (mediaType) options._tiktokFormat = normalizeFormat('tiktok', mediaType.toLowerCase(), `${prefix}.media_type`);
    const draft = b(['draft', 'isDraft']);
    if (draft === true) {
      throw new PaygPostInputError('TikTok Creator Inbox drafts are not supported by Sosial PAYG yet. Set draft to false to publish directly.');
    }
    if (
      hasKey(psd, ['video_cover_image_url', 'videoCoverImageUrl']) ||
      hasKey(entrySettings, ['video_cover_image_url', 'videoCoverImageUrl']) ||
      hasKey(rootSettings, ['video_cover_image_url', 'videoCoverImageUrl'])
    ) {
      warnings.push(`Ignored ${prefix}.video_cover_image_url for tiktok: Sosial supports video_cover_timestamp_ms only.`);
    }
    // Unknown keys inside the nested namespaces are worth flagging.
    const knownNested = new Set([
      'privacy_level', 'privacyLevel', 'allow_comment', 'allowComment', 'allow_duet', 'allowDuet',
      'allow_stitch', 'allowStitch', 'content_preview_confirmed', 'contentPreviewConfirmed',
      'express_consent_given', 'expressConsentGiven', 'brand_organic', 'brandOrganic',
      'is_brand_organic_post', 'isBrandOrganicPost', 'brand_content', 'brandContent',
      'brandPartnerPromote', 'brand_partner_promote', 'commercialContentType', 'commercial_content_type',
      'video_cover_timestamp_ms', 'videoCoverTimestampMs', 'photo_cover_index', 'photoCoverIndex',
      'media_type', 'mediaType', 'description', 'auto_add_music', 'autoAddMusic', 'draft',
      'video_cover_image_url', 'videoCoverImageUrl',
    ]);
    for (const [label, source] of [['tiktokSettings', entrySettings], ['root tiktokSettings', rootSettings]] as const) {
      for (const k of Object.keys(source)) {
        if (!knownNested.has(k)) warnings.push(`Ignored ${label}.${k} for tiktok: Sosial does not support that TikTok option yet.`);
      }
    }
  } else if (provider === 'bluesky') {
    copyNative(['bskyLangs', 'thread']);
    const langs = psd.langs;
    take('langs');
    if (langs !== undefined) {
      if (!Array.isArray(langs) || langs.some((x) => typeof x !== 'string')) {
        throw new PaygPostInputError(`${prefix}.langs must be an array of BCP-47 language codes.`);
      }
      const clean = langs.map((x) => String(x).trim()).filter(Boolean).slice(0, 3);
      if (clean.some((x) => !/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(x))) {
        throw new PaygPostInputError(`${prefix}.langs must contain valid BCP-47 codes.`);
      }
      if (clean.length) options.bskyLangs = clean;
    }
    const threadItems = psd.threadItems ?? psd.thread_items;
    take('threadItems', 'thread_items');
    if (threadItems !== undefined) {
      const parsed = parseThreadItems(threadItems, `${prefix}.threadItems`);
      options.thread = parsed.segments;
      captionOverride = parsed.segments[0];
      if (parsed.headMedia && !ctx.hasExplicitMedia && !ctx.targetMedia.length) mediaOverride = parsed.headMedia;
      if (parsed.warning) warnings.push(parsed.warning);
    }
  } else if (provider === 'pinterest') {
    copyNative(['pinBoardId', 'pinTitle', 'pinLink', 'pinCoverImageUrl', 'pinCoverKeyFrameTime']);
    const boardId = firstString(psd, ['boardId', 'board_id']);
    take('boardId', 'board_id');
    if (boardId) options.pinBoardId = boardId;
    const title = firstString(psd, ['title']);
    take('title');
    if (title) options.pinTitle = title.slice(0, 100);
    const link = firstString(psd, ['link', 'url']);
    take('link', 'url');
    if (link) options.pinLink = link;
    const coverImage = firstString(psd, ['coverImageUrl', 'cover_image_url']);
    take('coverImageUrl', 'cover_image_url');
    if (coverImage) options.pinCoverImageUrl = coverImage;
    const coverFrame = firstNumber(psd, ['coverImageKeyFrameTime', 'cover_image_key_frame_time']);
    take('coverImageKeyFrameTime', 'cover_image_key_frame_time');
    if (coverFrame !== undefined) options.pinCoverKeyFrameTime = coverFrame;
    for (const k of ['boardSectionId', 'board_section_id', 'isAiGenerated', 'is_ai_generated']) {
      if (Object.prototype.hasOwnProperty.call(psd, k)) warnIgnore(k);
      consumed.add(k);
    }
  } else if (provider === 'gmb') {
    for (const k of ['callToAction', 'call_to_action', 'topicType', 'topic_type', 'event', 'offer', 'locationId', 'location_id']) {
      if (Object.prototype.hasOwnProperty.call(psd, k)) warnIgnore(k);
      consumed.add(k);
    }
  } else {
    // Mastodon/Telegram/Discord/VK and the blogging channels have no extra
    // per-platform fields in the Zernio schema. Keep known native keys.
    copyNative(['thread', 'article', 'slug', 'tags', 'series', 'canonical_url']);
  }

  // Tagged people as platformSpecificData.userTags or tags on providers
  // whose mentions work from options.tags.
  if (provider !== 'youtube' && provider !== 'facebook' && provider !== 'instagram' && provider !== 'tiktok' && provider !== 'pinterest') {
    const rawTags = psd.userTags ?? psd.user_tags;
    take('userTags', 'user_tags');
    if (rawTags !== undefined) {
      const tags = parseTags(rawTags);
      if (tags.length) options.tags = tags;
    }
  }

  for (const key of Object.keys(psd)) {
    if (consumed.has(key)) continue;
    warnings.push(`Ignored ${prefix}.${key} for ${provider}: Sosial does not support that option yet.`);
  }

  return { ...(format ? { format } : {}), options, ...(captionOverride ? { captionOverride } : {}), ...(mediaOverride ? { mediaOverride } : {}), warnings };
}

export function parsePaygPostInput(body: Record<string, unknown>, timezone?: string): ParsedPaygPostInput {
  const rawPlatforms = Array.isArray(body.platforms) ? body.platforms : [];
  if (!rawPlatforms.length && body.isDraft !== true) {
    throw new PaygPostInputError('`platforms` is required, e.g. [{"platform":"linkedin","accountId":"..."}].');
  }
  if (rawPlatforms.length > 50) throw new PaygPostInputError('At most 50 platform targets per post.');

  const content = typeof body.content === 'string' ? body.content.trim()
    : typeof body.text === 'string' ? body.text.trim() : '';
  if (content.length > 10000) throw new PaygPostInputError('`content` must be 10,000 characters or fewer.');
  const title = typeof body.title === 'string' ? body.title.slice(0, 200) : '';

  const warnings: string[] = [];
  if (body.platformSpecificData !== undefined) {
    warnings.push('Ignored root-level "platformSpecificData": it is only read per platform, as platforms[].platformSpecificData.');
  }
  if (body.tiktokSettings !== undefined && !isObj(body.tiktokSettings)) {
    throw new PaygPostInputError('`tiktokSettings` must be an object.');
  }
  if (body.facebookSettings !== undefined && !isObj(body.facebookSettings)) {
    throw new PaygPostInputError('`facebookSettings` must be an object.');
  }

  const rootMedia = [
    ...parsePaygMediaList(body.mediaItems, 'mediaItems'),
    ...parsePaygMediaList(body.media_urls, 'media_urls'),
  ];
  if (rootMedia.length > 35) throw new PaygPostInputError('At most 35 media items per post.');

  const rawTags = body.tags;
  if (rawTags !== undefined && (!Array.isArray(rawTags) || rawTags.length > 100)) {
    throw new PaygPostInputError('`tags` must be an array of at most 100 tags.');
  }
  const rootTags = cleanYoutubeTags(rawTags);

  if (body.article !== undefined) {
    throw new PaygPostInputError('`article` is not supported on PAYG API platforms.');
  }

  if (rootMedia.some((m) => m.altText)) {
    warnings.push('mediaItems[].altText is not sent by Sosial yet and was stored for reference only.');
  }

  const targets: PaygTargetSpec[] = [];
  for (let i = 0; i < rawPlatforms.length; i++) {
    const p = rawPlatforms[i];
    if (!isObj(p)) throw new PaygPostInputError(`platforms[${i}] must be an object.`);
    const platformRaw = typeof p.platform === 'string' ? p.platform.trim() : '';
    const provider = platformRaw ? normalizePaygPlatform(platformRaw) : null;
    if (platformRaw && !provider) throw new PaygPostInputError(`platforms[${i}].platform is unsupported.`);
    if (!provider) throw new PaygPostInputError(`platforms[${i}].platform is required.`);
    const accountId = typeof p.accountId === 'string' ? p.accountId.trim()
      : typeof p.account_id === 'string' ? p.account_id.trim() : '';
    if (!accountId) throw new PaygPostInputError(`platforms[${i}].accountId is required.`);

    const customContent = typeof p.customContent === 'string' && p.customContent.trim()
      ? p.customContent.trim()
      : typeof p.custom_content === 'string' && p.custom_content.trim()
        ? p.custom_content.trim()
        : undefined;
    if (customContent && customContent.length > 10000) {
      throw new PaygPostInputError(`platforms[${i}].customContent must be 10,000 characters or fewer.`);
    }
    const customRaw = p.customMedia ?? p.custom_media;
    const customMedia = customRaw === undefined ? undefined : parsePaygMediaList(customRaw, `platforms[${i}].customMedia`);
    if (customMedia && customMedia.length > 35) throw new PaygPostInputError(`platforms[${i}].customMedia allows at most 35 items.`);
    if (customMedia?.some((m) => m.altText) && !rootMedia.some((m) => m.altText)) {
      warnings.push(`platforms[${i}].customMedia[].altText is not sent by Sosial yet and was stored for reference only.`);
    }
    const targetMedia = customMedia !== undefined ? customMedia : rootMedia;

    let psd: Obj = {};
    if (p.platformSpecificData !== undefined) {
      if (!isObj(p.platformSpecificData)) throw new PaygPostInputError(`platforms[${i}].platformSpecificData must be an object.`);
      psd = p.platformSpecificData;
    }

    const mapped = mapPlatformSpecificData({
      index: i,
      provider,
      psd,
      targetMedia,
      rootTikTokSettings: body.tiktokSettings,
      rootFacebookSettings: body.facebookSettings,
      rootTags,
      hasExplicitMedia: customMedia !== undefined || rootMedia.length > 0,
    });
    warnings.push(...mapped.warnings);

    let targetFormat = mapped.format;
    if (provider === 'tiktok' && !targetFormat) {
      const explicit = mapped.options._tiktokFormat;
      if (typeof explicit === 'string') targetFormat = explicit;
      delete mapped.options._tiktokFormat;
    }
    if (provider === 'youtube' && !targetFormat && targetMedia.length) targetFormat = 'video';
    if (provider === 'tiktok' && !targetFormat && targetMedia.length) {
      const explicitTypes = targetMedia.map((m) => m.type).filter(Boolean);
      if (explicitTypes.length === targetMedia.length) {
        if (explicitTypes.every((t) => t === 'video')) targetFormat = 'video';
        else if (explicitTypes.every((t) => t === 'image' || t === 'gif')) targetFormat = 'photo';
      }
    }
    // Handle platforms that have no explicit format; leave undefined so the
    // live app default publisher runs.
    if (targetFormat === undefined) {
      const defaultFormat: Record<string, string> = {
        facebook: 'post', instagram: 'post', threads: 'post',
      };
      if (provider === 'facebook' || provider === 'instagram' || provider === 'threads') targetFormat = defaultFormat[provider];
    }

    const options = mapped.options;
    const targetCaption = customContent ?? mapped.captionOverride ?? content;
    const finalMedia = mapped.mediaOverride && !customMedia && !rootMedia.length ? mapped.mediaOverride : targetMedia;
    const mediaThumb = finalMedia.find((m) => m.thumbnail)?.thumbnail;
    if (mediaThumb) {
      if (provider === 'youtube' || provider === 'instagram' || provider === 'facebook') {
        if (!options.cover_url) options.cover_url = mediaThumb;
      } else if (provider === 'pinterest') {
        if (!options.pinCoverImageUrl) options.pinCoverImageUrl = mediaThumb;
      }
    }
    const scheduleRaw = typeof p.scheduledFor === 'string' ? p.scheduledFor
      : typeof p.scheduled_for === 'string' ? p.scheduled_for : undefined;
    const scheduledFor = scheduleRaw !== undefined ? parsePaygScheduledFor(scheduleRaw, timezone) : undefined;

    targets.push({
      index: i,
      provider,
      accountId,
      caption: targetCaption,
      media: finalMedia,
      ...(targetFormat ? { format: targetFormat } : {}),
      options,
      ...(scheduledFor ? { scheduledFor } : {}),
    });
  }

  // Zernio lets the same account be listed twice (for example feed plus
  // story). Sosial stores one target per account, so merge compatible
  // duplicates and report a clear error when the variants differ.
  const merged: PaygTargetSpec[] = [];
  const byAccount = new Map<string, PaygTargetSpec>();
  for (const t of targets) {
    const prior = byAccount.get(t.accountId);
    if (!prior) {
      byAccount.set(t.accountId, t);
      merged.push(t);
      continue;
    }
    const sameCaption = prior.caption === t.caption;
    const sameMedia = JSON.stringify(prior.media) === JSON.stringify(t.media);
    const sameOptions = JSON.stringify(prior.options) === JSON.stringify(t.options);
    if (!sameCaption || !sameMedia || !sameOptions) {
      throw new PaygPostInputError(
        `Account ${t.accountId} was listed twice with different content, media or options. Sosial publishes one variant per account per request; send separate requests for different variants.`,
      );
    }
    const combined = mergeFormats(t.provider, prior.format, t.format);
    if (prior.format && t.format && !combined) {
      throw new PaygPostInputError(`Account ${t.accountId} was listed twice with incompatible formats.`);
    }
    if (combined) prior.format = combined;
    if (t.scheduledFor && prior.scheduledFor && t.scheduledFor !== prior.scheduledFor) {
      throw new PaygPostInputError(`Account ${t.accountId} was listed twice with different scheduledFor times.`);
    }
    if (t.scheduledFor && !prior.scheduledFor) prior.scheduledFor = t.scheduledFor;
  }

  const hasAnyMedia = merged.some((t) => t.media.length > 0);
  const allHaveSource = merged.length > 0 && merged.every((t) => {
    const thread = Array.isArray(t.options.thread) ? t.options.thread : [];
    return Boolean(t.caption.trim() || t.media.length || thread.length || t.options.article || t.options.linkUrl);
  });
  if (merged.length === 0) {
    if (body.isDraft !== true) {
      throw new PaygPostInputError('`platforms` is required, e.g. [{"platform":"linkedin","accountId":"..."}].');
    }
  } else if (!hasAnyMedia && !allHaveSource) {
    throw new PaygPostInputError('`content` is required and must not be empty.');
  }

  return { title, content, targets: merged, warnings: [...new Set(warnings)] };
}

export interface PaygMediaKindCounts {
  image: number;
  video: number;
}

/** Per-provider media count checks matching what the worker adapters send. */
export function paygMediaLimitError(provider: string, kinds: string[]): string | null {
  const images = kinds.filter((k) => k !== 'video').length;
  const videos = kinds.filter((k) => k === 'video').length;
  const mixed = images > 0 && videos > 0;
  switch (provider) {
    case 'tiktok':
      if (mixed) return 'TikTok cannot mix photos and video in one post.';
      if (images > 35) return 'TikTok photo posts allow at most 35 photos.';
      if (videos > 1) return 'TikTok video posts allow one video.';
      return null;
    case 'instagram':
      if (mixed) return 'Instagram mixed photo and video carousels are not supported by Sosial PAYG yet.';
      if (images > 20) return 'Instagram allows at most 20 images.';
      if (videos > 1) return 'Instagram allows one video per post.';
      return null;
    case 'facebook':
      if (mixed) return 'Facebook cannot mix photos and video in one post.';
      if (images > 20) return 'Facebook allows at most 20 images.';
      if (videos > 1) return 'Facebook allows one video per post.';
      return null;
    case 'threads':
      if (images + videos > 20) return 'Threads allows at most 20 media items.';
      return null;
    case 'x':
      if (mixed) return 'X cannot mix photos and video.';
      if (images > 4) return 'X allows at most 4 images.';
      if (videos > 1) return 'X allows one video per post.';
      return null;
    case 'linkedin':
      if (mixed) return 'LinkedIn cannot mix photos and video.';
      if (images > 9) return 'LinkedIn allows at most 9 images.';
      if (videos > 1) return 'LinkedIn allows one video per post.';
      return null;
    case 'bluesky':
      if (mixed) return 'Bluesky cannot mix photos and video.';
      if (images > 4) return 'Bluesky allows at most 4 images.';
      if (videos > 1) return 'Bluesky allows one video per post.';
      return null;
    case 'mastodon':
      if (mixed) return 'Mastodon takes images or one video, not both.';
      if (images > 4) return 'Mastodon allows at most 4 images.';
      if (videos > 1) return 'Mastodon allows one video per post.';
      return null;
    case 'pinterest':
      if (images > 4) return 'Pinterest allows at most 4 images.';
      if (videos > 1) return 'Pinterest allows one video Pin.';
      return null;
    case 'telegram':
      if (images + videos > 10) return 'Telegram allows at most 10 media items.';
      return null;
    case 'discord':
      if (images + videos > 10) return 'Discord allows at most 10 files.';
      return null;
    case 'vk':
      if (videos > 0) return 'VK video posts are not supported by Sosial yet.';
      if (images > 10) return 'VK allows at most 10 photos.';
      return null;
    case 'youtube':
      if (images > 0) return 'YouTube needs one video, not photos.';
      if (videos !== 1) return 'YouTube needs exactly one video.';
      return null;
    case 'gmb':
      if (images + videos > 0) return 'Google Business Profile media is not supported by Sosial PAYG yet.';
      return null;
    default:
      return null;
  }
}

export function paygMediaKindCounts(kinds: string[]): PaygMediaKindCounts {
  return {
    image: kinds.filter((k) => k !== 'video').length,
    video: kinds.filter((k) => k === 'video').length,
  };
}

/**
 * TikTok Business publishing (TikTok API for Business, Accounts API).
 *
 * Needs the video.publish scope on the TikTok Business token. TikTok pulls
 * the media itself from a link we sign (no chunked upload here):
 *   POST /business/video/publish/  { business_id, video_url, post_info, custom_thumbnail_url? }
 *   POST /business/photo/publish/  { business_id, photo_images, photo_cover_index, post_info }
 *   GET  /business/publish/status/ ?business_id&publish_id
 * Both publish calls require post_info.is_brand_organic and
 * post_info.is_branded_content (checked live against the API on 2026-12-19).
 */
import { businessRequest, BusinessApiError, businessScopesOf, ensureToken } from './tiktokBusiness';
import { hostPhoto, optionsOf, publishTikTokTarget, publishWith } from './tiktok';
import { needsPhotoLogin, photoLoginToken, pickPhotoChannel, type PhotoCandidate } from './tiktokPhotoLogin';
import { storageDownload, storageHeadSize, storageRemove, storageSign } from './rest';
import { coverMoment, ownCoverLink } from './tiktokCover';
import { fitTikTokVideo } from './tiktokVideo';
import { pullUrl } from './mediaPull';
import { env } from './env';
import { assertMediaAllowed } from './mediaLimits';
import { MissingScope } from './adapters/http';
import { info } from './logger';

const MEDIA_BUCKET = 'post-media';
/** Signed links must outlive TikTok's download queue. */
const PULL_LINK_SEC = 6 * 60 * 60;
/** A retry after a publish call would double-post, so wait processing out. */
const POLL_MS = 5 * 60 * 1000;
const MAX_PHOTOS = 35;
export const BUSINESS_PRIVACY = ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY'];

interface Bundle {
  target: { id: string; provider: string; caption: string | null; options: any; status: string };
  post: { id: string; title: string; body: string; workspace_id?: string };
  media: {
    storage_path: string;
    kind: string;
    mime_type: string | null;
    position: number;
    byte_size: number | null;
    duration_ms: number | null;
  }[];
  channel: { id: string; external_id: string; instance_url: string | null; metadata: any; oauth_app_id?: string | null };
  secrets: { access_secret_id: string | null; refresh_secret_id: string | null; expires_at: string | null };
}

type Tt = ReturnType<typeof optionsOf>;

/** Business posts default to public; an explicit audience is kept when valid. */
function privacyOf(tt: Tt): string | null {
  return BUSINESS_PRIVACY.includes(tt.privacy) ? tt.privacy : null;
}

/** post_info for /business/video/publish/ (caption up to 2200 chars). */
export function businessVideoPostInfo(tt: Tt, caption: string): Record<string, unknown> {
  const privacy = privacyOf(tt);
  return {
    ...(caption ? { caption: caption.slice(0, 2200) } : {}),
    ...(privacy ? { privacy_level: privacy } : {}),
    disable_comment: tt.disableComment,
    disable_duet: tt.disableDuet,
    disable_stitch: tt.disableStitch,
    is_brand_organic: tt.brandOrganic,
    is_branded_content: tt.brandContent,
    ...(tt.aiGenerated ? { is_ai_generated: true } : {}),
    ...(typeof tt.coverTimestampMs === 'number' && tt.coverTimestampMs >= 0
      ? { thumbnail_offset: Math.round(tt.coverTimestampMs) }
      : {}),
  };
}

/** post_info for /business/photo/publish/: short title, full caption. */
export function businessPhotoPostInfo(tt: Tt, caption: string): Record<string, unknown> {
  const privacy = privacyOf(tt);
  const description = (tt.description ?? caption).slice(0, 4000);
  const title = (caption.split('\n')[0] ?? '').slice(0, 90);
  return {
    ...(title ? { title } : {}),
    ...(description ? { caption: description } : {}),
    ...(privacy ? { privacy_level: privacy } : {}),
    disable_comment: tt.disableComment,
    auto_add_music: true,
    is_brand_organic: tt.brandOrganic,
    is_branded_content: tt.brandContent,
  };
}

/**
 * Posts made outside the composer carry no TikTok choices: open to comments,
 * duets and stitches like the TikTok app's own default. The composer and the
 * account's saved settings (ttDefaults) win when present.
 */
export function businessOptionsOf(options: any, saved?: any): Tt {
  const o = (options ?? {}) as Record<string, unknown>;
  const hasOwn = typeof o.ttPrivacy === 'string' && o.ttPrivacy.trim() !== '';
  const hasSaved = !!saved && typeof saved.privacy === 'string' && saved.privacy.trim() !== '';
  const tt = optionsOf(options, saved);
  if (hasOwn || hasSaved) return tt;
  return { ...tt, disableComment: false, disableDuet: false, disableStitch: false };
}

/** Publish ids live under different keys across API versions. */
export function publishIdOf(data: any): string {
  return String(data?.share_id ?? data?.publish_id ?? data?.publishId ?? '').trim();
}

export interface PublishState {
  done: boolean;
  failed: boolean;
  postId: string;
  reason: string;
  status: string;
}

/** Read /business/publish/status/ into done / failed / still processing. */
export function readPublishStatus(data: any): PublishState {
  const status = String(data?.status ?? data?.publish_status ?? '').toUpperCase();
  const ids = data?.post_ids ?? data?.publicaly_available_post_id ?? data?.item_ids;
  const postId = Array.isArray(ids) && ids.length
    ? String(ids[0])
    : String(data?.item_id ?? data?.post_id ?? data?.video_id ?? '');
  const reason = String(data?.reason ?? data?.fail_reason ?? data?.error_message ?? '').trim();
  const failed = /FAIL/.test(status);
  const done = !failed && (status === 'PUBLISH_COMPLETE' || status === 'PUBLISHED' || status === 'SUCCESS' || (!status && !!postId));
  return { done, failed, postId, reason, status };
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function pollPublish(
  token: string,
  businessId: string,
  publishId: string,
  kind: string,
): Promise<{ remoteId: string; settled?: boolean }> {
  const start = Date.now();
  let delay = 3000;
  let last = '';
  for (;;) {
    await sleep(delay);
    const data = await businessRequest<any>({
      token,
      path: '/business/publish/status/',
      query: { business_id: businessId, publish_id: publishId },
    });
    const s = readPublishStatus(data);
    if (s.status !== last) {
      info(`tiktok_business publish ${publishId.slice(0, 40)}: ${s.status || 'pending'} ${JSON.stringify(data).slice(0, 200)}`);
      last = s.status;
    }
    if (s.done) return { remoteId: s.postId ? `${s.postId},${publishId}` : publishId };
    if (s.failed) {
      const why = s.reason === 'picture_size_check_failed'
        ? 'media dimensions are outside TikTok limits (each video side must be 360 to 4096 px)'
        : s.reason;
      throw new Error(
        why
          ? `TikTok Business could not publish the ${kind}: ${why}`
          : `TikTok Business could not publish the ${kind}. TikTok gave no reason, check the file plays and try again.`,
      );
    }
    if (Date.now() - start > POLL_MS) {
      // Accepted by TikTok and still processing: settle on the publish id so
      // a retry never posts twice; the timeline sync links the video later.
      info(`tiktok_business publish ${publishId.slice(0, 40)}: still processing after 5 min, settling`);
      return { remoteId: publishId, settled: true };
    }
    delay = Math.min(Math.round(delay * 1.5), 10000);
  }
}

function friendly(e: unknown): Error {
  if (e instanceof MissingScope) {
    return new Error('TikTok Business posting permission missing. Reconnect TikTok Business and allow publishing (video.publish).');
  }
  if (e instanceof BusinessApiError) {
    if (e.code === 40104 || e.code === 40105) return new Error('TikTok Business session expired, reconnect TikTok Business.');
    if (/ownership verification/i.test(e.message)) {
      return new Error(
        'TikTok Business refused the media link: your site domain is not verified for the TikTok Business app yet. Verify the domain under URL properties in the TikTok developer portal, then retry.',
      );
    }
    if (e.code === 40000 && /scope/i.test(e.message)) {
      return new Error('TikTok Business posting permission missing. Reconnect TikTok Business and allow publishing (video.publish).');
    }
    return new Error(`TikTok Business: ${e.message}`);
  }
  return e instanceof Error ? e : new Error(String(e));
}

export async function publishTikTokBusinessTarget(bundle: Bundle): Promise<{ remoteId: string; remoteUrl: string }> {
  const b = bundle;
  const scopes = businessScopesOf(b.channel.metadata);
  if (scopes.length && !scopes.includes('video.publish')) {
    throw new Error('This TikTok Business account was connected without posting permission. Reconnect TikTok Business to allow publishing.');
  }
  const businessId = String(b.channel.metadata?.businessId || b.channel.external_id || '');
  if (!businessId) throw new Error('TikTok Business account id missing, reconnect TikTok Business.');
  const tt = businessOptionsOf(b.target.options, b.channel.metadata?.ttDefaults);
  if (tt.brandContent && tt.privacy === 'SELF_ONLY') {
    throw new Error('Branded content cannot be posted with "Only me", pick another audience and re-queue.');
  }
  const caption = (b.target.caption ?? b.post.body ?? '').trim();
  const videos = (b.media ?? []).filter((m) => m.kind === 'video').sort((a, z) => a.position - z.position);
  const images = (b.media ?? []).filter((m) => m.kind === 'image').sort((a, z) => a.position - z.position);
  if (videos.length && images.length) throw new Error('TikTok can’t mix photos and video, send one or the other.');
  if (!videos.length && !images.length) throw new Error('TikTok needs a photo or video, text-only is not allowed by their API.');

  // Photos go out through the same account's original TikTok login (see
  // tiktokPhotoLogin.ts); TikTok's Business photo publish refuses them all.
  if (images.length) return publishPhotosViaLogin(b);

  const token = await ensureToken(b);
  const username = String(b.channel.metadata?.username ?? '').trim();
  let coverScratch = '';
  let videoScratch = '';
  try {
    let publishId = '';
    let kind = 'video';
    if (videos.length) {
      const v = videos[0];
      await assertMediaAllowed('tiktok_business', [v], async () => v.byte_size ?? (await storageHeadSize(MEDIA_BUCKET, v.storage_path)));
      // TikTok rejects videos outside its 360..4096 px window; fit only when needed.
      const fitted = await fitTikTokVideo(v.storage_path);
      if (fitted) videoScratch = fitted.scratch;
      const videoPath = fitted?.scratch ?? v.storage_path;
      // TikTok pulls only from a domain verified for the app and refuses
      // redirects, so the link is our own streaming route on WORKER_SITE_URL.
      const url = pullUrl(videoPath, 'video.mp4', PULL_LINK_SEC);
      // An own picture wins; TikTok then ignores the moment of the video.
      const own = await ownCoverLink(b.target.options, PULL_LINK_SEC);
      coverScratch = own?.scratch ?? '';
      tt.coverTimestampMs = own ? undefined : await coverMoment(tt.coverTimestampMs, v);
      info(`tiktok_business target ${b.target.id}: VIDEO (${privacyOf(tt) ?? 'default audience'})`);
      const data = await businessRequest<any>({
        token,
        method: 'POST',
        path: '/business/video/publish/',
        body: {
          business_id: businessId,
          video_url: url,
          ...(own ? { custom_thumbnail_url: own.url } : {}),
          post_info: businessVideoPostInfo(tt, caption),
        },
      });
      publishId = publishIdOf(data);
    } else {
      kind = images.length > 1 ? 'photos' : 'photo';
      const list = images.slice(0, MAX_PHOTOS);
      // The photo host (TT_PHOTO_HOST, verified domain) also fits each
      // photo into TikTok's 1080p box; without one, our own pull route.
      const host = String(b.channel.metadata?.ttPhotoHost ?? env('TT_PHOTO_HOST') ?? '').trim().replace(/\/+$/, '');
      const urls: string[] = [];
      for (let i = 0; i < list.length; i++) {
        const m = list[i];
        if (!host) {
          urls.push(pullUrl(m.storage_path, `photo-${i + 1}.jpg`, PULL_LINK_SEC));
          continue;
        }
        let raw: Buffer;
        try {
          raw = await storageDownload(await storageSign(MEDIA_BUCKET, m.storage_path));
        } catch (e: any) {
          throw new Error(`Photo ${i + 1}: download failed, ${e?.message ?? 'storage error'}`);
        }
        const mime = /^image\//.test(m.mime_type ?? '') ? String(m.mime_type) : 'image/jpeg';
        urls.push(await hostPhoto(host, raw, mime, `Photo ${i + 1}`));
      }
      info(`tiktok_business target ${b.target.id}: PHOTOS x${urls.length} (${privacyOf(tt) ?? 'default audience'})`);
      const data = await businessRequest<any>({
        token,
        method: 'POST',
        path: '/business/photo/publish/',
        body: {
          business_id: businessId,
          photo_images: urls,
          photo_cover_index: Math.max(0, Math.min(tt.coverIndex ?? 0, urls.length - 1)),
          post_info: businessPhotoPostInfo(tt, caption),
        },
      });
      publishId = publishIdOf(data);
    }
    if (!publishId) throw new Error('TikTok Business accepted the post but returned no publish id.');
    const { remoteId, settled } = await pollPublish(token, businessId, publishId, kind);
    // Still processing: TikTok may not have fetched the media yet.
    if (settled) {
      coverScratch = '';
      videoScratch = '';
    }
    const itemId = remoteId.includes(',') ? remoteId.split(',')[0] : '';
    const remoteUrl = itemId && username ? `https://www.tiktok.com/@${username}/${kind === 'video' ? 'video' : 'photo'}/${itemId}` : '';
    return { remoteId, remoteUrl };
  } catch (e) {
    throw friendly(e);
  } finally {
    if (coverScratch) await storageRemove(MEDIA_BUCKET, coverScratch).catch(() => {});
    if (videoScratch) await storageRemove(MEDIA_BUCKET, videoScratch).catch(() => {});
  }
}

/** Publish a Business account's photo post with its original TikTok login. */
async function publishPhotosViaLogin(b: Bundle): Promise<{ remoteId: string; remoteUrl: string }> {
  const { rest } = await import('./db.js');
  const handle = String(b.channel.metadata?.username ?? '').trim();
  // The login kept with the channel itself (connect flow, p310) comes first.
  const own = await photoLoginToken(b.channel.id);
  if (own) {
    info(`tiktok_business target ${b.target.id}: PHOTOS via the channel's TikTok login`);
    const { publishId } = await publishWith({ ...b, target: { ...b.target, provider: 'tiktok' } } as any, own);
    return { remoteId: publishId, remoteUrl: '' };
  }
  const ws = String(b.post.workspace_id ?? '');
  if (!ws) throw new Error(needsPhotoLogin(handle));
  const originals = await rest<PhotoCandidate[]>(
    `/rest/v1/connected_channels?workspace_id=eq.${encodeURIComponent(ws)}&provider=eq.tiktok&status=eq.connected&select=id,display_name,metadata`,
  );
  const pick = pickPhotoChannel(b.channel.metadata, originals ?? []);
  if (!pick) throw new Error(needsPhotoLogin(handle));
  const rows = await rest<any[]>(
    `/rest/v1/connected_channels?id=eq.${pick.id}&select=id,external_id,instance_url,metadata,oauth_app_id,channel_tokens(access_token_secret_id,refresh_token_secret_id,expires_at)`,
  );
  const ch = rows?.[0];
  const tok = Array.isArray(ch?.channel_tokens) ? ch.channel_tokens[0] : ch?.channel_tokens;
  if (!ch || !tok) throw new Error(needsPhotoLogin(handle));
  info(`tiktok_business target ${b.target.id}: PHOTOS via TikTok login ${pick.id}`);
  const { publishId } = await publishTikTokTarget({
    ...b,
    target: { ...b.target, provider: 'tiktok' },
    channel: { id: ch.id, external_id: ch.external_id, instance_url: ch.instance_url, metadata: ch.metadata, oauth_app_id: ch.oauth_app_id },
    secrets: { access_secret_id: tok.access_token_secret_id, refresh_secret_id: tok.refresh_token_secret_id, expires_at: tok.expires_at },
  } as any);
  return { remoteId: publishId, remoteUrl: '' };
}

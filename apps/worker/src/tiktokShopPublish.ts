/**
 * A TikTok video or photo post with a yellow shop link (options.ttShop,
 * picked in Create).
 *
 *   video:  upload -> TikTok checks video and product -> post -> wait for the result
 *   photos: upload each one -> post -> wait for the result (TikTok has no check for them)
 *
 * TikTok's check can outlast one worker job, so every step is saved on the
 * target (options.ttShopRun) and the job is parked, then picks up where it
 * was. The posting step is written down BEFORE the call: when its answer is
 * lost, the post is never sent a second time on its own.
 */
import { rest } from './db';
import { info } from './logger';
import { restPatch, storageHeadSize } from './rest';
import { optionsOf } from './tiktok';
import {
  POST_VIDEO_PATH,
  SHOP_VIDEO_MAX,
  ShopNoAnswer,
  ShopPostError,
  ShopRefused,
  shopCall,
  shopLoginRow,
  shopToken,
  readRange,
  shopVideoType,
  uploadShopPhoto,
  uploadShopVideo,
} from './tiktokShop';
import { shopPhoto } from './tiktokShopPhoto';

const MEDIA_BUCKET = 'post-media';
/** One job polls this long (the worker cuts a job at 120 s), then parks. */
const TURN_MS = 60_000;
const POLL_MS = 5_000;
const PARK_MS = 30_000;
const CHECK_GIVE_UP_MS = 30 * 60_000;
/** Accepted but still processing: call it sent, it is on TikTok's side. */
const RESULT_GIVE_UP_MS = 15 * 60_000;
/** TikTok asks for at least two photos behind a shop link; 35 is its own post limit. */
const PHOTOS_MIN = 2;
const PHOTOS_MAX = 35;
/** A photo is shrunk to TikTok's 10 MB; a bigger original than this is refused. */
const PHOTO_READ_MAX = 25 * 1024 * 1024;

/** Not finished: run the job again later, no attempt used. */
export class ShopWait extends Error {
  constructor(readonly runAt: string) {
    super('waiting for TikTok');
  }
}

interface ShopLink {
  channelId: string;
  productId: string;
  linkTitle: string;
}

interface ShopRun {
  /** Copied posts copy their options: another target's run is not ours. */
  targetId: string;
  fileId?: string;
  /** Photos handed over so far, in the post's order. */
  photoUris?: string[];
  taskId?: string;
  checkAt?: string;
  checked?: boolean;
  postingAt?: string;
  /** TikTok's id of the post, video or photos. */
  videoId?: string;
  postedAt?: string;
}

interface Bundle {
  target: { id: string; provider: string; caption: string | null; options: any };
  post: { body: string };
  media: { storage_path: string; kind: string; mime_type: string | null; position: number; byte_size?: number | null }[];
  channel: { id: string };
}

export const isShopPost = (provider: string, options: any): boolean =>
  (provider === 'tiktok' || provider === 'tiktok_business') && !!options?.ttShop;

export function shopRunOf(options: any, targetId: string): ShopRun | null {
  const run = options?.ttShopRun;
  return run && typeof run === 'object' && run.targetId === targetId ? (run as ShopRun) : null;
}

/** The link as TikTok takes it, or a reason it can't be used. */
export function shopLinkOf(options: any, channelId: string): ShopLink {
  const s = options?.ttShop ?? {};
  const productId = String(s.productId ?? '');
  const linkTitle = String(s.linkTitle ?? '').trim();
  if (String(s.channelId ?? '') !== channelId) {
    throw new ShopPostError('This product was picked for another TikTok account. Pick it again for this one.');
  }
  if (!/^\d{1,30}$/.test(productId)) throw new ShopPostError('The product for the shop link is missing. Pick it again.');
  if (!linkTitle || linkTitle.length > 29) throw new ShopPostError('The words on the shop link must be 1 to 29 characters.');
  return { channelId, productId, linkTitle };
}

const TRY_LATER = 'TikTok Shop did not answer.';

/** TikTok's refusals in plain words; the rest keep TikTok's own message. */
export function shopRefusal(code: number, reason: string): string {
  switch (code) {
    case 105005:
      return 'Sosial has no permission to post with a shop link for this account. Connect TikTok Shop again and allow everything.';
    case 16011007:
      return 'The words on the shop link are too long. Keep them under 30 characters.';
    case 16011009:
      return 'TikTok did not accept the words on the shop link. Change them and retry.';
    case 16011069:
      return 'The shop link can only have letters, numbers and spaces.';
    case 170001002:
      return 'This account may not sell on TikTok Shop yet. Check its TikTok Shop status in the TikTok app.';
    case 170001011:
    case 170001012:
      return 'This product is no longer available on TikTok Shop. Pick another one.';
    case 170001020:
      return 'TikTok says this account posts with a shop link too often. Wait a while, then retry.';
    case 170001060:
    case 170001061:
    case 170001062:
      return 'This account reached its TikTok limit for shop posts. Try again later.';
    default:
      return `TikTok Shop refused this: ${reason || `error ${code}`}`;
  }
}

/** The violation check decides; TikTok's quality tips never block a post. */
export function readCheck(data: any): { state: 'ok' | 'bad' | 'wait'; reason: string } {
  const c = data?.precheck_task?.violation_check_result ?? {};
  const status = String(c.status ?? '').toUpperCase();
  if (status === 'SUCCESS') return { state: 'ok', reason: '' };
  if (status !== 'FAIL') return { state: 'wait', reason: '' };
  const reason = (Array.isArray(c.issues) ? c.issues : [])
    .map((i: any) => [i?.risk, i?.suggestions].map((x) => String(x ?? '').trim()).filter(Boolean).join(': '))
    .filter(Boolean)
    .join(' ');
  return { state: 'bad', reason };
}

/** Steps before posting: safe to run again, so only a refusal ends the post. */
async function step<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (e) {
    if (e instanceof ShopNoAnswer) throw new ShopPostError(TRY_LATER, 'transient');
    if (e instanceof ShopRefused) {
      const busy = e.code === 36009003 || e.code === 38007001;
      throw new ShopPostError(busy ? TRY_LATER : shopRefusal(e.code, e.reason), busy ? 'transient' : 'permanent');
    }
    throw e;
  }
}

const UNSURE =
  'TikTok did not confirm this shop post, so it may be live already. Check the account in TikTok first: retrying posts it again.';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const later = () => new ShopWait(new Date(Date.now() + PARK_MS).toISOString());

type Result = { remoteId: string; remoteUrl: string };
const running = new Map<string, Promise<Result>>();

/**
 * One run per target: a job cut off at its time limit keeps working in the
 * background, and its retry must join that run, not start a second one.
 */
export function publishShopPost(b: Bundle): Promise<Result> {
  const id = b.target.id;
  const old = running.get(id);
  if (old) return old;
  const p = work(b).finally(() => running.delete(id));
  running.set(id, p);
  return p;
}

async function work(b: Bundle): Promise<Result> {
  const id = b.target.id;
  const channelId = b.channel.id;
  const until = Date.now() + TURN_MS;

  // The job's copy can be older than what the last run saved.
  const rows = await rest<{ status: string; options: any; remote_id: string | null; remote_url: string | null }[]>(
    `/rest/v1/post_targets?id=eq.${encodeURIComponent(id)}&select=status,options,remote_id,remote_url`,
  );
  const row = rows?.[0];
  if (!row) throw new ShopPostError('This post no longer exists.');
  if (row.status === 'sent') return { remoteId: row.remote_id ?? '', remoteUrl: row.remote_url ?? '' };
  if (row.status !== 'queued' && row.status !== 'publishing') throw new ShopPostError('This post is no longer queued.');

  const options = row.options ?? {};
  let run: ShopRun = shopRunOf(options, id) ?? { targetId: id };
  const save = async (patch: Partial<ShopRun>): Promise<void> => {
    run = { ...run, ...patch };
    await restPatch('post_targets', id, { options: { ...options, ttShopRun: run } });
  };
  /** A finished run is forgotten, so Retry starts from the beginning. */
  const forget = () => {
    const { ttShopRun: _done, ...rest } = options;
    return restPatch('post_targets', id, { options: rest });
  };

  try {
    const link = shopLinkOf(options, channelId);
    const product_link_info = { product_id: link.productId, title: link.linkTitle };
    const { username } = await shopLoginRow(channelId);
    const media = (b.media ?? []).slice().sort((x, y) => x.position - y.position);
    const photos = media.length > 0 && media.every((m) => m.kind === 'image');

    if (!run.videoId) {
      // The last run stopped between sending the post and hearing back.
      if (run.postingAt) throw new ShopPostError(UNSURE);

      if (photos) {
        if (media.length < PHOTOS_MIN || media.length > PHOTOS_MAX) {
          throw new ShopPostError(`A photo post with a shop link needs ${PHOTOS_MIN} to ${PHOTOS_MAX} photos.`);
        }
        for (let i = run.photoUris?.length ?? 0; i < media.length; i++) {
          if (Date.now() > until) throw later();
          const m = media[i];
          const size = (await storageHeadSize(MEDIA_BUCKET, m.storage_path)) ?? m.byte_size ?? 0;
          if (!size) throw new ShopPostError('Could not read a photo from storage.', 'transient');
          if (size > PHOTO_READ_MAX) throw new ShopPostError(`Photo ${i + 1} is over 25 MB. Use a smaller one.`);
          const raw = await readRange(MEDIA_BUCKET, m.storage_path, 0, size - 1);
          const ready = await shopPhoto(raw).catch(() => {
            throw new ShopPostError(`Photo ${i + 1} could not be opened. Use a JPG, PNG or WebP photo.`);
          });
          const uri = await step(uploadShopPhoto(channelId, ready));
          await save({ photoUris: [...(run.photoUris ?? []), uri] });
        }
        info(`tiktok_shop target ${id}: ${media.length} photos uploaded`);
      } else if (!run.fileId) {
        const v = media[0];
        if (!v || media.length !== 1 || v.kind !== 'video') {
          throw new ShopPostError('A shop link needs one video, or only photos.');
        }
        const type = shopVideoType(v.mime_type, v.storage_path);
        if (!type) throw new ShopPostError('Shop videos must be MP4, MOV or WebM.');
        const size = (await storageHeadSize(MEDIA_BUCKET, v.storage_path)) ?? v.byte_size ?? 0;
        if (!size) throw new ShopPostError('Could not read the video from storage.', 'transient');
        if (size > SHOP_VIDEO_MAX) throw new ShopPostError('Shop videos can be up to 500 MB.');
        info(`tiktok_shop target ${id}: uploading ${Math.round(size / 1048576)} MB`);
        await save({ fileId: await step(uploadShopVideo(channelId, { bucket: MEDIA_BUCKET, path: v.storage_path, size, type })) });
      }

      if (!photos && !run.taskId) {
        const d = await step(
          shopCall(channelId, {
            path: '/affiliate_creator/202511/videos/precheck_task',
            json: { video_info: { file_id: run.fileId }, product_link_info },
          }),
        );
        const taskId = String(d?.precheck?.task_id ?? '');
        if (!taskId) throw new ShopPostError(TRY_LATER, 'transient');
        await save({ taskId, checkAt: new Date().toISOString() });
      }

      while (!photos && !run.checked) {
        let c: ReturnType<typeof readCheck>;
        try {
          c = readCheck(
            await step(shopCall(channelId, { path: `/affiliate_creator/202601/videos/precheck_tasks/${encodeURIComponent(run.taskId!)}` })),
          );
        } catch (e) {
          // TikTok answers "internal error" in the first seconds of a check:
          // ask again shortly instead of sitting out the queue's backoff.
          if (!(e instanceof ShopPostError) || e.kind !== 'transient') throw e;
          c = { state: 'wait', reason: '' };
        }
        if (c.state === 'bad') {
          throw new ShopPostError(`TikTok's check stopped this shop video. ${c.reason || 'It gave no reason.'}`);
        }
        if (c.state === 'ok') {
          await save({ checked: true });
          break;
        }
        if (Date.now() - Date.parse(run.checkAt ?? '') > CHECK_GIVE_UP_MS) {
          throw new ShopPostError('TikTok did not finish checking this video. Nothing was posted, retry later.');
        }
        if (Date.now() > until) throw later();
        await sleep(POLL_MS);
      }

      const { coverTimestampMs: cover, aiGenerated } = optionsOf(options);
      const caption = (b.target.caption ?? b.post.body ?? '').trim().slice(0, 4000);
      // Renew the login now, so a login hiccup can't look like a lost post.
      await shopToken(channelId);
      await save({ postingAt: new Date().toISOString() });
      let d: any;
      try {
        d = await shopCall(channelId, photos ? {
          path: '/affiliate_creator/202610/photos',
          json: {
            photos_info: run.photoUris!.map((uri) => ({ photo_file_uris: uri })),
            title: caption,
            // 1 = the same product on every photo.
            link_info: { post_type: '1', links: [{ product_id: link.productId, link_title: link.linkTitle }] },
            ...(aiGenerated ? { is_ai_generated: true } : {}),
          },
          timeoutMs: 45_000,
        } : {
          path: POST_VIDEO_PATH,
          json: {
            video_info: {
              file_id: run.fileId,
              title: caption,
              ...(typeof cover === 'number' && cover >= 0 ? { cover_timestamp_ms: Math.round(cover) } : {}),
            },
            product_link_info,
          },
          timeoutMs: 45_000,
        });
      } catch (e) {
        // Internal errors say nothing about whether the video went out.
        if (e instanceof ShopRefused && ![36009003, 38007001, 170001050].includes(e.code)) {
          throw new ShopPostError(shopRefusal(e.code, e.reason));
        }
        // The token refresh runs before the post is sent.
        if (e instanceof ShopPostError && e.kind === 'transient') await save({ postingAt: undefined });
        if (e instanceof ShopPostError) throw e;
        throw new ShopPostError(UNSURE);
      }
      const videoId = String((photos ? d?.photo?.photo_post_id : d?.video?.id) ?? '');
      if (!videoId) throw new ShopPostError(UNSURE);
      info(`tiktok_shop target ${id}: posted ${videoId}${d?.quota ? ` (quota ${d.quota})` : ''}`);
      await save({ videoId, postedAt: new Date().toISOString() });
    }

    const videoId = run.videoId!;
    const done: Result = {
      remoteId: videoId,
      remoteUrl: username ? `https://www.tiktok.com/@${username}/${photos ? 'photo' : 'video'}/${videoId}` : '',
    };
    for (;;) {
      let status = '';
      try {
        const at = encodeURIComponent(videoId);
        const d = await shopCall(channelId, {
          path: photos ? `/affiliate_creator/202511/photos/${at}/status` : `/affiliate_creator/202509/videos/${at}/status`,
        });
        status = String((photos ? d?.photo : d?.video)?.post_status ?? '').toUpperCase();
      } catch (e) {
        // It is posted: a failed read only means asking again.
        if (!(e instanceof ShopNoAnswer || e instanceof ShopRefused || e instanceof ShopPostError)) throw e;
      }
      if (status === 'SUCCESS') return done;
      if (status === 'FAIL') {
        throw new ShopPostError(`TikTok did not publish this shop post and gave no reason. Check the ${photos ? 'photos' : 'video'} and product, then retry.`);
      }
      if (Date.now() - Date.parse(run.postedAt ?? '') > RESULT_GIVE_UP_MS) {
        info(`tiktok_shop target ${id}: ${videoId} still processing, settling`);
        return done;
      }
      if (Date.now() > until) throw later();
      await sleep(POLL_MS);
    }
  } catch (e) {
    if (e instanceof ShopPostError && e.kind === 'permanent') await forget();
    throw e;
  }
}

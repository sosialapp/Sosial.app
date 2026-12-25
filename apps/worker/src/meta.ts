/** Server-side Facebook Page and Instagram Business publishing. */
import { markTargetProgress, readSecret } from './db';
import { restPatch, storageDownload, storageSign, storageHeadSize } from './rest';
import { warn } from './logger';
import { assertMediaAllowed } from './mediaLimits';
import { instagramFeedImage, instagramStoryImage, removeScratch } from './publishImages';
import { publishErrorKind } from './publishErrors';
import { applyMentionText, handleFits, instagramUserTags, planMentions, type MentionPlan, type PostTag } from './mentions';
import { coverImage, type CoverImage } from './coverImage';
import { tagResultOf, tagsOf, type TagResult } from './tags';

const FB_GRAPH = 'https://graph.facebook.com/v27.0';
const IG_GRAPH = 'https://graph.instagram.com';
const IG_WAIT_MS = 180_000;
/** A job is given up and retried after 120 s, so a slower upload must not publish. */
const REEL_PUBLISH_BEFORE_MS = 90_000;

interface Bundle {
  target: { id: string; provider: string; caption: string | null; options: any; format: string | null };
  post: { id: string; title: string; body: string };
  media: {
    storage_path: string;
    kind: string;
    mime_type: string | null;
    position: number;
    byte_size: number | null;
    duration_ms: number | null;
  }[];
  channel: { id: string; external_id: string; instance_url: string | null; metadata: any };
  secrets: { access_secret_id: string | null; refresh_secret_id: string | null; expires_at: string | null };
}

function errorText(j: any, fallback: string): string {
  return String(j?.error?.message || j?.message || fallback);
}

async function json(r: Response): Promise<any> {
  return r.json().catch(() => ({}));
}

async function token(b: Bundle): Promise<string> {
  if (!b.secrets.access_secret_id) throw new Error(`${b.target.provider} token missing, reconnect the channel.`);
  const value = await readSecret(b.secrets.access_secret_id);
  if (!value) throw new Error(`${b.target.provider} token unavailable, reconnect the channel.`);
  return value;
}

function media(b: Bundle, kind?: string) {
  return (b.media ?? [])
    .filter((m) => !kind || m.kind === kind)
    .sort((a, z) => a.position - z.position);
}

/**
 * The formats one target should publish. New posts carry the whole list in
 * options.formats ("post+story" arrives as ["post","story"]); older rows have
 * a single post_targets.format. Reel and post are the feed choice, story is
 * additive.
 */
export function formatsOf(bundle: Bundle): string[] {
  const raw = (bundle.target as { options?: { formats?: unknown } }).options?.formats;
  const list = Array.isArray(raw)
    ? raw.filter((x): x is string => typeof x === 'string' && !!x).map((x) => x.toLowerCase())
    : [];
  if (list.length) return list;
  const single = String(bundle.target.format ?? '').toLowerCase();
  return single ? [single] : ['post'];
}

/** The feed format: reel wins over post; null when the target is story-only. */
export function feedOf(formats: string[]): 'post' | 'reel' | null {
  if (formats.includes('reel')) return 'reel';
  if (formats.includes('post')) return 'post';
  return null;
}

async function fbForm(path: string, accessToken: string, fields: Record<string, string>, file?: { name: string; mime: string; bytes: Buffer }): Promise<string> {
  const form = new FormData();
  for (const [key, value] of Object.entries({ ...fields, access_token: accessToken })) form.append(key, value);
  if (file) form.append('source', new Blob([new Uint8Array(file.bytes) as unknown as BlobPart], { type: file.mime }), file.name);
  const r = await fetch(`${FB_GRAPH}${path}`, { method: 'POST', body: form });
  const j = await json(r);
  if (!r.ok || j.error || (!j.id && !j.post_id)) throw new Error(errorText(j, 'Facebook publish failed.'));
  return String(j.post_id ?? j.id);
}

async function fbVideoStory(b: Bundle, pageId: string, tokenValue: string, video: ReturnType<typeof media>[number]): Promise<string> {
  await assertMediaAllowed('facebook', [video], async () => {
    if (video.byte_size) return video.byte_size;
    const head = await storageHeadSize('post-media', video.storage_path);
    if (head === null) throw new Error('Video: could not read its size from storage.');
    return head;
  });
  const url = await storageSign('post-media', video.storage_path, 3600);
  // Meta's resumable session: start -> upload (file_url header, no body) -> finish.
  const init = await fetch(`${FB_GRAPH}/${pageId}/video_stories?upload_phase=start&access_token=${encodeURIComponent(tokenValue)}`, { method: 'POST' });
  const ij = await json(init);
  const videoId = String(ij?.video_id ?? ij?.id ?? '');
  const uploadUrl = String(ij?.upload_url ?? '');
  if (!init.ok || ij.error || !videoId || !uploadUrl) throw new Error(errorText(ij, 'Facebook story upload init failed.'));
  const up = await fetch(uploadUrl, {
    method: 'POST',
    headers: { Authorization: `OAuth ${tokenValue}`, file_url: url },
  });
  const uj = await json(up).catch(() => ({}));
  if (!up.ok || uj?.error || uj?.success === false) throw new Error(errorText(uj, 'Facebook story upload failed.'));
  const fin = await fetch(
    `${FB_GRAPH}/${pageId}/video_stories?upload_phase=finish&video_id=${encodeURIComponent(videoId)}&access_token=${encodeURIComponent(tokenValue)}`,
    { method: 'POST' },
  );
  const fj = await json(fin);
  if (!fin.ok || fj.error) throw new Error(errorText(fj, 'Facebook story publish failed.'));
  return String(fj.post_id ?? fj.id ?? videoId);
}

/**
 * A Reel through Meta's Reels session, used when the post must carry the "AI
 * info" label: /videos has no such field and ignores it without an error.
 * The cover is set before the finish call, so a refused label or cover means
 * nothing is published. Reels take 3 to 90 seconds.
 * `saveId` stores the reel's id the moment Facebook accepts it, so a retry
 * settles on it instead of posting twice; null clears it after a failure.
 */
export async function fbLabelledReel(
  pageId: string,
  tokenValue: string,
  videoUrl: string,
  caption: string,
  cover: CoverImage | null,
  saveId: (id: string | null) => Promise<void>,
  pollMs = 5000,
): Promise<string> {
  const startedAt = Date.now();
  const post = async (path: string, fields: Record<string, string>): Promise<any> => {
    const r = await fetch(`${FB_GRAPH}/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...fields, access_token: tokenValue }),
    });
    const j = await json(r);
    if (!r.ok || j.error || j.success === false) throw new Error(errorText(j, 'Facebook reel publish failed.'));
    return j;
  };
  const start = await post(`${pageId}/video_reels`, { upload_phase: 'start' });
  const videoId = String(start.video_id ?? '');
  const uploadUrl = String(start.upload_url ?? '');
  if (!videoId || !uploadUrl) throw new Error('Facebook reel upload init failed.');
  const up = await fetch(uploadUrl, { method: 'POST', headers: { Authorization: `OAuth ${tokenValue}`, file_url: videoUrl } });
  const uj = await json(up);
  if (!up.ok || uj.error || uj.success === false) throw new Error(errorText(uj, 'Facebook reel upload failed.'));
  if (cover) {
    const form = new FormData();
    form.append('access_token', tokenValue);
    form.append('is_preferred', 'true');
    form.append('source', cover.blob, cover.name);
    const r = await fetch(`${FB_GRAPH}/${videoId}/thumbnails`, { method: 'POST', body: form });
    const j = await json(r);
    if (!r.ok || j.error || j.success === false) throw new Error(`Facebook refused the cover: ${errorText(j, 'no reason given')}`);
  }
  if (Date.now() - startedAt > REEL_PUBLISH_BEFORE_MS) throw new Error('Facebook reel upload timed out, nothing was posted.');
  await post(`${pageId}/video_reels`, {
    upload_phase: 'finish',
    video_id: videoId,
    video_state: 'PUBLISHED',
    description: caption,
    is_ai_generated: 'true',
  });
  await saveId(videoId);
  // Facebook has the reel now: only a clear "failed" may fail the target. Any
  // other trouble settles on the id, because a retry would post it twice.
  for (let i = 0; i < 12; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    const st = await fetch(`${FB_GRAPH}/${videoId}?fields=status&access_token=${encodeURIComponent(tokenValue)}`, { signal: AbortSignal.timeout(10_000) })
      .then(json)
      .catch(() => ({}));
    const s = st?.status ?? {};
    const failed = [s.uploading_phase, s.processing_phase, s.publishing_phase].find((p) => p?.status === 'error');
    if (failed || s.video_status === 'error') {
      await saveId(null);
      const why = failed?.error?.message ?? failed?.errors?.[0]?.message;
      throw new Error(`Facebook could not process the video${why ? `: ${why}` : '.'}`);
    }
    if (s.publishing_phase?.status === 'complete' || s.video_status === 'ready') break;
  }
  return videoId;
}

async function fbStory(b: Bundle, pageId: string, tokenValue: string): Promise<string> {
  const video = media(b, 'video')[0];
  if (video) return fbVideoStory(b, pageId, tokenValue, video);
  const image = media(b, 'image')[0];
  if (!image) throw new Error('Facebook stories need a photo or video.');
  const url = await storageSign('post-media', image.storage_path, 3600);
  // Page photo stories do not accept image_url. Upload an unpublished photo
  // first, then publish the story with its photo_id.
  const upQuery = new URLSearchParams({ url, published: 'false', access_token: tokenValue });
  const upRes = await fetch(`${FB_GRAPH}/${pageId}/photos`, { method: 'POST', body: upQuery });
  const upJ = await json(upRes);
  if (!upRes.ok || upJ.error || !upJ.id) {
    throw new Error(errorText(upJ, 'Facebook story photo upload failed.'));
  }
  const r = await fetch(`${FB_GRAPH}/${pageId}/photo_stories`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ photo_id: String(upJ.id), access_token: tokenValue }),
  });
  const j = await json(r);
  if (!r.ok || j.error || (!j.post_id && !j.id)) throw new Error(errorText(j, 'Facebook story failed.'));
  return String(j.post_id ?? j.id);
}

export async function publishFacebookTarget(bundle: Bundle): Promise<{ remoteId: string; remoteUrl: string }> {
  const b = bundle as Bundle;
  const tokenValue = await token(b);
  const pageId = b.channel.external_id;
  const caption = b.target.caption ?? b.post.body ?? '';
  const formats = formatsOf(b);
  const wantStory = formats.includes('story');
  const feed = feedOf(formats) ?? (wantStory ? null : 'post');
  // Story first: if it fails nothing else is posted, so a retry cannot
  // duplicate the feed post.
  const storyId = wantStory ? await fbStory(b, pageId, tokenValue) : '';
  if (!feed) return { remoteId: storyId, remoteUrl: '' };

  const video = media(b, 'video')[0];
  if (video) {
    await assertMediaAllowed('facebook', [video], async () => {
      if (video.byte_size) return video.byte_size;
      const head = await storageHeadSize('post-media', video.storage_path);
      if (head === null) throw new Error('Video: could not read its size from storage.');
      return head;
    });
    // Graph pulls the bytes itself (file_url), no 128 MB buffer on the worker,
    // so multi-GB videos work. The signed URL must outlive the crawl.
    const url = await storageSign('post-media', video.storage_path, 3600);
    let cover: CoverImage | null;
    try {
      cover = await coverImage(b.target.options);
      if (feed === 'reel' && b.target.options?.aiGenerated === true) {
        const saveId = async (id: string | null): Promise<void> => {
          const saved = id
            ? markTargetProgress(b.target.id, id, `https://www.facebook.com/reel/${id}`)
            : restPatch('post_targets', b.target.id, { remote_id: null, remote_url: null });
          await saved.catch((e) => warn(`facebook target ${b.target.id}: could not save the reel id (${String(e?.message ?? e).slice(0, 120)})`));
        };
        const id = await fbLabelledReel(pageId, tokenValue, url, caption, cover, saveId);
        return { remoteId: id, remoteUrl: `https://www.facebook.com/reel/${id}` };
      }
    } catch (e) {
      // The story is already live: a retry of this job would post it twice.
      if (storyId) throw new Error('The story went out, but Facebook did not take the video or its cover. Post it again without the story.');
      throw e;
    }
    const fields = { description: caption, file_url: url, access_token: tokenValue };
    let init: RequestInit = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fields) };
    if (cover) {
      const form = new FormData();
      for (const [key, value] of Object.entries(fields)) form.append(key, value);
      form.append('thumb', cover.blob, cover.name);
      init = { method: 'POST', body: form };
    }
    const r = await fetch(`${FB_GRAPH}/${pageId}/videos`, init);
    const j = await json(r);
    if (!r.ok || j.error || (!j.id && !j.post_id)) throw new Error(errorText(j, 'Facebook publish failed.'));
    const id = String(j.post_id ?? j.id);
    return { remoteId: id, remoteUrl: `https://www.facebook.com/${id}` };
  }
  const images = media(b, 'image');
  if (images.length === 1) {
    const image = images[0];
    const bytes = await storageDownload(await storageSign('post-media', image.storage_path));
    const id = await fbForm(`/${pageId}/photos`, tokenValue, { caption }, {
      name: 'sosial.jpg', mime: image.mime_type || 'image/jpeg', bytes,
    });
    return { remoteId: id, remoteUrl: `https://www.facebook.com/${id}` };
  }
  if (images.length > 1) {
    const ids: string[] = [];
    for (const image of images.slice(0, 20)) {
      const bytes = await storageDownload(await storageSign('post-media', image.storage_path));
      ids.push(await fbForm(`/${pageId}/photos`, tokenValue, { published: 'false' }, {
        name: 'sosial.jpg', mime: image.mime_type || 'image/jpeg', bytes,
      }));
    }
    const r = await fetch(`${FB_GRAPH}/${pageId}/feed`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: caption, attached_media: ids.map((id) => ({ media_fbid: id })), access_token: tokenValue }),
    });
    const j = await json(r);
    if (!r.ok || j.error || !j.id) throw new Error(errorText(j, 'Facebook photo post failed.'));
    return { remoteId: String(j.id), remoteUrl: `https://www.facebook.com/${j.id}` };
  }
  const r = await fetch(`${FB_GRAPH}/${pageId}/feed`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: caption, access_token: tokenValue }),
  });
  const j = await json(r);
  if (!r.ok || j.error || !j.id) throw new Error(errorText(j, 'Facebook post failed.'));
  return { remoteId: String(j.id), remoteUrl: `https://www.facebook.com/${j.id}` };
}

async function waitInstagram(id: string, accessToken: string): Promise<void> {
  const start = Date.now();
  let delay = 1500;
  for (;;) {
    const r = await fetch(`${IG_GRAPH}/${id}?fields=status_code&access_token=${encodeURIComponent(accessToken)}`);
    const j = await json(r);
    const status = String(j?.status_code ?? '').toUpperCase();
    if (status === 'FINISHED') return;
    if (status === 'ERROR') throw new Error('Instagram could not process the media.');
    if (Date.now() - start >= IG_WAIT_MS) throw new Error(`Instagram media is still processing (${status || 'unknown'}).`);
    await new Promise((resolve) => setTimeout(resolve, delay));
    delay = Math.min(delay * 2, 6000);
  }
}

async function igCreate(id: string, accessToken: string, params: Record<string, string>): Promise<string> {
  const query = new URLSearchParams({ ...params, access_token: accessToken });
  const r = await fetch(`${IG_GRAPH}/${id}/media?${query}`, { method: 'POST' });
  const j = await json(r);
  if (!r.ok || j.error || !j.id) throw new Error(errorText(j, 'Instagram container failed.'));
  return String(j.id);
}

/**
 * Photo tags for one publish (feed or story). Instagram refuses a whole
 * container when it dislikes a tag (unknown or private account, tags on a
 * surface that takes none), so a refused tagged container is retried once
 * without `user_tags`, with the tags as @mentions in the caption instead
 * (Instagram links those itself). `mode` records which one went out.
 */
interface IgTagState {
  tags: PostTag[];
  /** The caption with the tags written as @mentions (the fallback). */
  textCaption: string;
  mode?: 'tagged' | 'text';
  note?: string;
}

export function igTagState(tags: PostTag[], caption: string): IgTagState {
  const fit = tags.filter((t) => handleFits('instagram', t.handle));
  const plan: MentionPlan = {
    provider: 'instagram',
    behaviour: 'link',
    tags: fit.map((t) => ({ handle: t.handle, kind: 'link', text: `@${t.handle}` })),
  };
  return { tags: fit, textCaption: applyMentionText(caption, plan), mode: fit.length ? 'tagged' : undefined };
}

/**
 * igCreate with photo tags. `build(caption)` makes the params; `withPosition`
 * is false for reels and stories (Instagram takes usernames only there).
 * Once a container refused the tags, later ones in the same publish (the
 * other carousel slides) skip them too.
 */
export async function igCreateTagged(
  create: (params: Record<string, string>) => Promise<string>,
  build: (caption: string | null) => Record<string, string>,
  state: IgTagState,
  withPosition: boolean,
): Promise<string> {
  if (state.mode !== 'tagged') return create(build(state.mode === 'text' ? state.textCaption : null));
  const userTags = instagramUserTags(state.tags, withPosition);
  try {
    return await create({ ...build(null), user_tags: JSON.stringify(userTags) });
  } catch (e: any) {
    const message = String(e?.message ?? e ?? '');
    // Throttling is not about the tags; let the dispatcher wait it out.
    if (publishErrorKind(message) === 'rate') throw e;
    state.mode = 'text';
    state.note = message.slice(0, 200);
    return create(build(state.textCaption));
  }
}

/** Instagram's "AI info" self-disclosure. Goes on the carousel, never its slides. */
export function igAiLabel(options: any): Record<string, string> {
  return options?.aiGenerated === true ? { is_ai_generated: 'true' } : {};
}

async function igStory(b: Bundle, igId: string, accessToken: string): Promise<{ id: string; tags: IgTagState }> {
  const caption = b.target.caption ?? b.post.body ?? '';
  const tags = igTagState(tagsOf(b), caption);
  const create = (params: Record<string, string>) => igCreate(igId, accessToken, params);
  const video = media(b, 'video')[0];
  const image = media(b, 'image')[0];
  let scratch: string | undefined;
  try {
    let creationId: string;
    if (video) {
      const url = await storageSign('post-media', video.storage_path, 3600);
      creationId = await igCreateTagged(create, (c) => ({ media_type: 'STORIES', video_url: url, caption: c ?? caption, ...igAiLabel(b.target.options) }), tags, false);
    } else if (image) {
      const hosted = await instagramStoryImage(image);
      scratch = hosted.scratchKey;
      creationId = await igCreateTagged(create, (c) => ({ media_type: 'STORIES', image_url: hosted.url, caption: c ?? caption, ...igAiLabel(b.target.options) }), tags, false);
    } else {
      throw new Error('Instagram stories need a photo or video.');
    }
    await waitInstagram(creationId, accessToken);
    const r = await fetch(`${IG_GRAPH}/${igId}/media_publish?creation_id=${encodeURIComponent(creationId)}&access_token=${encodeURIComponent(accessToken)}`, { method: 'POST' });
    const j = await json(r);
    if (!r.ok || j.error || !j.id) throw new Error(errorText(j, 'Instagram story publish failed.'));
    return { id: String(j.id), tags };
  } finally {
    await removeScratch([scratch]);
  }
}

/** The target's tag outcome across its story and feed publishes. */
function igTagResult(all: PostTag[], story: IgTagState | null, feed: IgTagState | null): TagResult | undefined {
  if (!all.length) return undefined;
  const result = tagResultOf(planMentions('instagram', all));
  if (story?.mode) result.story = story.mode;
  if (feed?.mode) result.feed = feed.mode;
  const note = feed?.note ?? story?.note;
  if (note) result.note = note;
  // Photo tags that never held went out as caption @mentions (links).
  const held = story?.mode !== 'text' && feed?.mode !== 'text';
  if (!held && result.photo.length) {
    result.linked = result.photo;
    result.photo = [];
  }
  return result;
}

/**
 * The post's real Instagram address. Links use a short code, not the media
 * id, so /p/<media id>/ goes nowhere; ask Graph for the permalink. Empty when
 * it can't be read (like stories), which the app shows as no link.
 */
export async function igPermalink(mediaId: string, accessToken: string): Promise<string> {
  try {
    const r = await fetch(
      `${IG_GRAPH}/${encodeURIComponent(mediaId)}?fields=permalink&access_token=${encodeURIComponent(accessToken)}`,
      { signal: AbortSignal.timeout(8000) },
    );
    const j = await json(r);
    const link = typeof j?.permalink === 'string' ? j.permalink : '';
    return /^https:\/\/(www\.)?instagram\.com\//.test(link) ? link : '';
  } catch {
    return '';
  }
}

export async function publishInstagramTarget(bundle: Bundle): Promise<{ remoteId: string; remoteUrl: string; tagResult?: TagResult }> {
  const b = bundle as Bundle;
  const accessToken = await token(b);
  const igId = b.channel.external_id;
  const caption = b.target.caption ?? b.post.body ?? '';
  const videos = media(b, 'video');
  const images = media(b, 'image');
  const formats = formatsOf(b);
  const wantStory = formats.includes('story');
  const feed = feedOf(formats) ?? (wantStory ? null : 'post');
  await assertMediaAllowed('instagram', [...videos, ...images], async (m) => {
    if (m.byte_size) return m.byte_size;
    const head = await storageHeadSize('post-media', m.storage_path);
    if (head === null) throw new Error('Media: could not read its size from storage.');
    return head;
  });
  // Story first: a story failure leaves nothing else posted, so a retry
  // cannot duplicate the feed post.
  const allTags = tagsOf(b);
  const story = wantStory ? await igStory(b, igId, accessToken) : null;
  const storyId = story?.id ?? '';
  if (!feed) return { remoteId: storyId, remoteUrl: '', tagResult: igTagResult(allTags, story?.tags ?? null, null) };
  const tags = igTagState(allTags, caption);
  const create = (params: Record<string, string>) => igCreate(igId, accessToken, params);

  // Feed images are normalized to Instagram's allowed ratio (4:5 … 1.91:1)
  // before the container is created: a template canvas authored for stories
  // otherwise fails with "this aspect ratio is not supported". Converted
  // copies are scratch objects, removed once Instagram has the media.
  const scratch: (string | undefined)[] = [];
  try {
    let creationId: string;
    if (videos.length) {
      const url = await storageSign('post-media', videos[0].storage_path, 3600);
      // Cover: a stored object is signed at publish time (a pre-signed URL could
      // expire before a scheduled post); otherwise use the public web URL.
      let coverUrl = '';
      const coverPath = String(b.target.options?.cover_path ?? '');
      if (coverPath) {
        try {
          coverUrl = await storageSign('post-media', coverPath, 3600);
        } catch {
          coverUrl = '';
        }
      }
      if (!coverUrl) coverUrl = String(b.target.options?.cover_url ?? '');
      creationId = await igCreateTagged(
        create,
        (c) => ({
          media_type: 'REELS',
          video_url: url,
          caption: c ?? caption,
          share_to_feed: b.target.options?.igShareToFeed === false ? 'false' : 'true',
          ...(coverUrl ? { cover_url: coverUrl } : {}),
          ...igAiLabel(b.target.options),
        }),
        tags,
        false,
      );
    } else if (images.length === 1) {
      const hosted = await instagramFeedImage(images[0]);
      scratch.push(hosted.scratchKey);
      creationId = await igCreateTagged(create, (c) => ({ image_url: hosted.url, caption: c ?? caption, ...igAiLabel(b.target.options) }), tags, true);
    } else if (images.length > 1) {
      const children: string[] = [];
      for (const image of images.slice(0, 20)) {
        const hosted = await instagramFeedImage(image);
        scratch.push(hosted.scratchKey);
        // Every slide carries the photo tags; the carousel itself takes none.
        children.push(await igCreateTagged(create, () => ({ image_url: hosted.url, is_carousel_item: 'true' }), tags, true));
      }
      creationId = await igCreate(igId, accessToken, {
        media_type: 'CAROUSEL',
        children: children.join(','),
        caption: tags.mode === 'text' ? tags.textCaption : caption,
        ...igAiLabel(b.target.options),
      });
    } else {
      throw new Error('Instagram needs a photo or video.');
    }
    await waitInstagram(creationId, accessToken).catch((e) => {
      // The story is already live: a retry of this job would post it twice.
      if (storyId) throw new Error('The story went out, but Instagram did not finish preparing the post. Post it again without the story.');
      throw e;
    });
    const r = await fetch(`${IG_GRAPH}/${igId}/media_publish?creation_id=${encodeURIComponent(creationId)}&access_token=${encodeURIComponent(accessToken)}`, { method: 'POST' });
    const j = await json(r);
    if (!r.ok || j.error || !j.id) throw new Error(errorText(j, 'Instagram publish failed.'));
    const remoteId = String(j.id);
    return {
      remoteId,
      remoteUrl: await igPermalink(remoteId, accessToken),
      tagResult: igTagResult(allTags, story?.tags ?? null, tags),
    };
  } finally {
    await removeScratch(scratch);
  }
}

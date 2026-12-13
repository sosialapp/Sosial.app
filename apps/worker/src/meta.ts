/** Server-side Facebook Page and Instagram Business publishing. */
import { readSecret } from './db';
import { storageDownload, storageSign, storageHeadSize } from './rest';
import { assertMediaAllowed } from './mediaLimits';
import { instagramFeedImage, removeScratch } from './publishImages';

const FB_GRAPH = 'https://graph.facebook.com/v21.0';
const IG_GRAPH = 'https://graph.instagram.com';
const IG_WAIT_MS = 90_000;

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

async function fbStory(b: Bundle, pageId: string, tokenValue: string): Promise<string> {
  const video = media(b, 'video')[0];
  if (video) return fbVideoStory(b, pageId, tokenValue, video);
  const image = media(b, 'image')[0];
  if (!image) throw new Error('Facebook stories need a photo or video.');
  const url = await storageSign('post-media', image.storage_path, 3600);
  const r = await fetch(`${FB_GRAPH}/${pageId}/photo_stories`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image_url: url, access_token: tokenValue }),
  });
  const j = await json(r);
  if (!r.ok || j.error || !j.id) throw new Error(errorText(j, 'Facebook story failed.'));
  return String(j.id);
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
    const r = await fetch(`${FB_GRAPH}/${pageId}/videos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ description: caption, file_url: url, access_token: tokenValue }),
    });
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
    for (const image of images.slice(0, 10)) {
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

async function igStory(b: Bundle, igId: string, accessToken: string): Promise<string> {
  const caption = b.target.caption ?? b.post.body ?? '';
  const video = media(b, 'video')[0];
  const image = media(b, 'image')[0];
  let creationId: string;
  if (video) {
    const url = await storageSign('post-media', video.storage_path, 3600);
    creationId = await igCreate(igId, accessToken, { media_type: 'STORIES', video_url: url, caption });
  } else if (image) {
    const url = await storageSign('post-media', image.storage_path, 3600);
    creationId = await igCreate(igId, accessToken, { media_type: 'STORIES', image_url: url, caption });
  } else {
    throw new Error('Instagram stories need a photo or video.');
  }
  await waitInstagram(creationId, accessToken);
  const r = await fetch(`${IG_GRAPH}/${igId}/media_publish?creation_id=${encodeURIComponent(creationId)}&access_token=${encodeURIComponent(accessToken)}`, { method: 'POST' });
  const j = await json(r);
  if (!r.ok || j.error || !j.id) throw new Error(errorText(j, 'Instagram story publish failed.'));
  return String(j.id);
}

export async function publishInstagramTarget(bundle: Bundle): Promise<{ remoteId: string; remoteUrl: string }> {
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
  const storyId = wantStory ? await igStory(b, igId, accessToken) : '';
  if (!feed) return { remoteId: storyId, remoteUrl: '' };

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
      creationId = await igCreate(igId, accessToken, {
        media_type: 'REELS',
        video_url: url,
        caption,
        share_to_feed: 'true',
        ...(coverUrl ? { cover_url: coverUrl } : {}),
      });
    } else if (images.length === 1) {
      const hosted = await instagramFeedImage(images[0]);
      scratch.push(hosted.scratchKey);
      creationId = await igCreate(igId, accessToken, { image_url: hosted.url, caption });
    } else if (images.length > 1) {
      const children: string[] = [];
      for (const image of images.slice(0, 10)) {
        const hosted = await instagramFeedImage(image);
        scratch.push(hosted.scratchKey);
        children.push(await igCreate(igId, accessToken, { image_url: hosted.url, is_carousel_item: 'true' }));
      }
      creationId = await igCreate(igId, accessToken, { media_type: 'CAROUSEL', children: children.join(','), caption });
    } else {
      throw new Error('Instagram needs a photo or video.');
    }
    await waitInstagram(creationId, accessToken);
    const r = await fetch(`${IG_GRAPH}/${igId}/media_publish?creation_id=${encodeURIComponent(creationId)}&access_token=${encodeURIComponent(accessToken)}`, { method: 'POST' });
    const j = await json(r);
    if (!r.ok || j.error || !j.id) throw new Error(errorText(j, 'Instagram publish failed.'));
    const remoteId = String(j.id);
    return { remoteId, remoteUrl: `https://www.instagram.com/p/${remoteId}/` };
  } finally {
    await removeScratch(scratch);
  }
}

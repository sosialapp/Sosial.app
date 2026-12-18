/**
 * LinkedIn publish adapter. Ports publishLinkedIn from src/utils/liPublish.ts:
 * text (≤3000 chars) + up to 9 photos as a member post, or as the picked
 * Company Page when channel metadata carries liOrgId. Each image is a 3-step
 * dance (initializeUpload → PUT raw bytes → urn:li:image:…), then POST
 * /rest/posts returns 201 with the id in the x-restli-id header. Access token
 * (~60d) refreshes via the rotating refresh token, Vault-backed.
 */
import { liFetch } from './liVersion';
import { leasedRefresh } from './tokenLease';
import { readSecret, updateSecret } from './db';
import { storageSign, storageDownload, storageStream, storageHeadSize } from './rest';
import { VIDEO_PLATFORM_MAX_BYTES } from './mediaLimits';
import { env } from './env';
import { info } from './logger';
import { byoOAuthApp } from './oauthApp';
import { planMentions, resolveLinkedInOrg, type FetchLike } from './mentions';
import { tagResultOf, tagsOf, withMentionText, type TagResult } from './tags';

const LI_API = 'https://api.linkedin.com';
const LI_TOKEN_ENDPOINT = 'https://www.linkedin.com/oauth/v2/accessToken';
const LI_VERSION = '202601';
const MAX_IMAGES = 9;
const MAX_TEXT = 3000;
const MAX_BYTES = 10 * 1024 * 1024; // LinkedIn rejects images over 10 MB

interface Bundle {
  target: { id: string; provider: string; caption: string | null; options: any; status: string };
  post: { id: string; title: string; body: string };
  media: { storage_path: string; kind: string; mime_type: string | null; byte_size?: number | null; position: number }[];
  channel: { id: string; external_id: string; instance_url: string | null; metadata: any; oauth_app_id?: string | null };
  secrets: { access_secret_id: string | null; refresh_secret_id: string | null; expires_at: string | null };
}

const vH = (token: string): Record<string, string> => ({
  Authorization: `Bearer ${token}`,
  'LinkedIn-Version': LI_VERSION,
  'X-Restli-Protocol-Version': '2.0.0',
});

/** LinkedIn publish errors look like { message, status }. */
function lpubErr(j: any, status: number, fallback: string): string {
  const m = typeof j?.message === 'string' && j.message ? j.message : fallback;
  if (status === 401) return 'LinkedIn session expired, reconnect LinkedIn.';
  if (status === 403) {
    return `${m}, check the “Share on LinkedIn” product is added in the portal (posting as a Page also needs the Marketing Developer Platform product).`;
  }
  if (status === 429) return 'LinkedIn rate limit hit, the job will retry shortly.';
  if (status === 422) return m;
  return `${m} (${status})`;
}

/** LinkedIn OAuth client: BYO app when the channel has one, else Sosial's. */
async function clientCreds(channel: { oauth_app_id?: string | null }): Promise<{ id: string; secret: string }> {
  const byo = await byoOAuthApp(channel.oauth_app_id);
  if (byo) return { id: byo.id, secret: byo.secret };
  const id = env('LI_CLIENT_ID');
  const secret = env('LI_CLIENT_SECRET');
  if (!id || !secret) {
    throw new Error('LinkedIn cloud publishing needs LI_CLIENT_ID + LI_CLIENT_SECRET on the worker (see apps/worker/.env.example).');
  }
  return { id, secret };
}

/** Also records when the renewal itself ends (refresh token lifetime), so
 *  channel-alerts can warn before the user has to reconnect (p164). */
async function patchExpiry(channelId: string, expiresAt: Date, refreshExpiresAt?: Date | null): Promise<void> {
  const { required } = await import('./env.js');
  const base = required('WORKER_SUPABASE_URL').replace(/\/+$/, '');
  const k = required('WORKER_SERVICE_ROLE_KEY');
  const r = await fetch(`${base}/rest/v1/channel_tokens?channel_id=eq.${encodeURIComponent(channelId)}`, {
    method: 'PATCH',
    headers: {
      apikey: k,
      Authorization: `Bearer ${k}`,
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: JSON.stringify({
      expires_at: expiresAt.toISOString(),
      ...(refreshExpiresAt ? { refresh_expires_at: refreshExpiresAt.toISOString() } : {}),
      updated_at: new Date().toISOString(),
    }),
  });
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    throw new Error(`patch channel_tokens (${r.status}): ${t.slice(0, 200)}`);
  }
}

/** Valid access token, refreshing 10 min before expiry (Vault-backed). */
export async function ensureToken(b: Bundle, force = false): Promise<string> {
  const fresh =
    !force && b.secrets.expires_at && Date.parse(b.secrets.expires_at) > Date.now() + 600000;
  if (fresh && b.secrets.access_secret_id) {
    const access = await readSecret(b.secrets.access_secret_id);
    if (access) return access;
  }
  return leasedRefresh(b.channel.id, b.secrets, force, async (s) => {
    if (!s.refresh_token_secret_id) {
      throw new Error('LinkedIn session expired, toggle cloud publishing off and on in Connect to refresh.');
    }
    const refresh = await readSecret(s.refresh_token_secret_id);
    if (!refresh) throw new Error('LinkedIn session expired, toggle cloud publishing off and on in Connect to refresh.');
    const { id, secret } = await clientCreds(b.channel);
    const r = await fetch(LI_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refresh,
        client_id: id,
        client_secret: secret,
      }).toString(),
    });
    const j: any = await r.json().catch(() => ({}));
    if (!j?.access_token) {
      const msg = String(j?.error_description || j?.error || j?.message || `LinkedIn token refresh failed (HTTP ${r.status})`);
      if (/invalid_grant|invalid_request|expired|unauthorized/i.test(msg)) {
        throw new Error('LinkedIn session expired, reconnect LinkedIn.');
      }
      throw new Error(`${msg}, will retry.`);
    }
    const newAccess = String(j.access_token);
    const newRefresh = String(j.refresh_token || refresh);
    await updateSecret(s.refresh_token_secret_id, newRefresh);
    if (s.access_token_secret_id) await updateSecret(s.access_token_secret_id, newAccess);
    const rx = Number(j.refresh_token_expires_in);
    await patchExpiry(b.channel.id, new Date(Date.now() + Number(j.expires_in ?? 5184000) * 1000), rx > 0 ? new Date(Date.now() + rx * 1000) : null);
    return newAccess;
  });
}

function mimeFor(storagePath: string, stored: string | null): string {
  if (/^image\//.test(stored ?? '')) return String(stored);
  const u = String(storagePath ?? '').toLowerCase().split('?')[0];
  if (u.endsWith('.jpg') || u.endsWith('.jpeg')) return 'image/jpeg';
  if (u.endsWith('.webp')) return 'image/webp';
  if (u.endsWith('.gif')) return 'image/gif';
  return 'image/png';
}

function fitText(t: string): string {
  const s = (t ?? '').trim();
  const chars = [...s];
  if (chars.length <= MAX_TEXT) return s;
  return chars.slice(0, MAX_TEXT - 1).join('') + '…';
}

/**
 * One image, 3 steps: initializeUpload → PUT raw bytes to the signed URL
 * (no auth header, the URL is the auth) → urn:li:image:… for the post.
 */
async function uploadImage(token: string, owner: string, buf: Buffer, mime: string, tag: string): Promise<string> {
  if (buf.byteLength > MAX_BYTES) {
    throw new Error(`${tag}: over LinkedIn’s 10 MB limit.`);
  }
  const init = await liFetch(`${LI_API}/rest/images?action=initializeUpload`, {
    method: 'POST',
    headers: { ...vH(token), 'Content-Type': 'application/json' },
    body: JSON.stringify({ initializeUploadRequest: { owner } }),
  });
  const ij: any = await init.json().catch(() => ({}));
  const uploadUrl = String(ij?.value?.uploadUrl ?? '');
  const urn = String(ij?.value?.image ?? '');
  if (!init.ok || !uploadUrl || !urn) {
    throw new Error(`${tag}: ${lpubErr(ij, init.status, 'LinkedIn upload init failed.')}`);
  }
  const put = await fetch(uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': mime },
    body: new Uint8Array(buf) as unknown as BodyInit,
  });
  if (!put.ok) throw new Error(`${tag}: bytes rejected (${put.status}).`);
  return urn;
}

const MAX_VIDEO_BYTES = VIDEO_PLATFORM_MAX_BYTES.linkedin;
const VIDEO_PROCESS_MS = 4 * 60 * 1000;

/**
 * One video: initializeUpload (returns one signed URL per ≤4 MB part) → stream
 * each byte range from storage and PUT it → finalizeUpload → poll until
 * LinkedIn has processed it. Memory stays bounded to one part, so multi-GB
 * videos never sit in the worker heap.
 */
async function uploadVideo(token: string, owner: string, storagePath: string, totalBytes: number, tag: string): Promise<string> {
  if (totalBytes > MAX_VIDEO_BYTES) {
    throw new Error(`${tag}: over ${Math.round(MAX_VIDEO_BYTES / 1048576)} MB, trim or compress it.`);
  }
  const init = await liFetch(`${LI_API}/rest/videos?action=initializeUpload`, {
    method: 'POST',
    headers: { ...vH(token), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      initializeUploadRequest: { owner, fileSizeBytes: totalBytes, uploadCaptions: false, uploadThumbnail: false },
    }),
  });
  const ij: any = await init.json().catch(() => ({}));
  const urn = String(ij?.value?.video ?? '');
  const token2 = String(ij?.value?.uploadToken ?? '');
  const parts: { uploadUrl: string; firstByte: number; lastByte: number }[] = Array.isArray(ij?.value?.uploadInstructions)
    ? ij.value.uploadInstructions
    : [];
  if (!init.ok || !urn || parts.length === 0) {
    throw new Error(`${tag}: ${lpubErr(ij, init.status, 'LinkedIn video upload init failed.')}`);
  }
  const etags: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const len = p.lastByte - p.firstByte + 1;
    const stream = await storageStream('post-media', storagePath, { start: p.firstByte, end: p.lastByte });
    if (!stream) throw new Error(`${tag}: video vanished from storage mid-upload.`);
    const put = await fetch(p.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(len) },
      body: stream.body as unknown as BodyInit,
      duplex: 'half',
    } as RequestInit & { duplex: 'half' });
    await put.arrayBuffer().catch(() => null);
    if (!put.ok) throw new Error(`${tag}: part ${i + 1}/${parts.length} rejected (${put.status}).`);
    const etag = put.headers.get('etag');
    if (!etag) throw new Error(`${tag}: LinkedIn returned no ETag for part ${i + 1}.`);
    etags.push(etag.replace(/^"|"$/g, ''));
  }
  // Finalize: LinkedIn answers 5xx here now and then, sometimes after it has
  // actually accepted the upload. On a 5xx, look at the video first (already
  // PROCESSING / AVAILABLE = it worked), else wait and finalize again. Only
  // the finalize is retried: the parts are uploaded and must not be resent.
  for (let attempt = 0; ; attempt++) {
    const fin = await liFetch(`${LI_API}/rest/videos?action=finalizeUpload`, {
      method: 'POST',
      headers: { ...vH(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ finalizeUploadRequest: { video: urn, uploadToken: token2, uploadedPartIds: etags } }),
    });
    if (fin.ok) break;
    const fj: any = await fin.json().catch(() => ({}));
    if (fin.status < 500 || attempt >= 3) {
      throw new Error(`${tag}: ${lpubErr(fj, fin.status, 'LinkedIn video finalize failed.')}`);
    }
    const probe = await liFetch(`${LI_API}/rest/videos/${encodeURIComponent(urn)}`, { headers: vH(token) }).catch(() => null);
    const pj: any = probe ? await probe.json().catch(() => ({})) : {};
    if (['PROCESSING', 'AVAILABLE'].includes(String(pj?.status ?? ''))) break;
    await new Promise((r) => setTimeout(r, [3_000, 8_000, 20_000][attempt]));
  }
  const t0 = Date.now();
  for (;;) {
    const st = await liFetch(`${LI_API}/rest/videos/${encodeURIComponent(urn)}`, { headers: vH(token) });
    const sj: any = await st.json().catch(() => ({}));
    const s = String(sj?.status ?? '');
    if (s === 'AVAILABLE') return urn;
    if (s === 'PROCESSING_FAILED') throw new Error(`${tag}: LinkedIn could not process the video (use MP4, H.264, 3 s to 10 min).`);
    if (Date.now() - t0 > VIDEO_PROCESS_MS) throw new Error(`${tag}: LinkedIn is still processing the video, try again later.`);
    await new Promise((r) => setTimeout(r, 4000));
  }
}

/** The article link card a target asks for (target options linkUrl, with
 *  linkTitle / linkDescription), or null. Only http(s) URLs are accepted, and
 *  the worker never fetches the URL (LinkedIn does that when readers open it),
 *  so there is nothing to scrape and no server-side request to abuse. LinkedIn
 *  needs a title: the option, else the post title, else the site's hostname. */
export function linkArticle(
  options: any,
  postTitle: string,
): { source: string; title: string; description?: string } | null {
  const raw = typeof options?.linkUrl === 'string' ? options.linkUrl.trim() : '';
  if (!raw || raw.length > 2000) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const title =
    String(options?.linkTitle ?? '').trim().slice(0, 200) || String(postTitle ?? '').trim().slice(0, 200) || u.hostname;
  const description = String(options?.linkDescription ?? '').trim().slice(0, 250);
  return { source: u.toString(), title, ...(description ? { description } : {}) };
}

/** Full target publish. The post opens at feed/update/<urn> (checked live). */
export function linkedInPostUrl(urn: string): string {
  return /^urn:li:(share|ugcPost|activity):\d+$/.test(urn) ? `https://www.linkedin.com/feed/update/${urn}/` : '';
}

/** One forced refresh and one retry when LinkedIn refuses the token (401):
 *  the request was refused, so nothing was posted. */
export async function publishLinkedInTarget(bundle: Bundle): Promise<{ remoteId: string; remoteUrl: string; tagResult?: TagResult }> {
  try {
    return await publishLinkedInTargetOnce(bundle, false);
  } catch (e: any) {
    if (!/session expired/i.test(String(e?.message ?? ''))) throw e;
    return publishLinkedInTargetOnce(bundle, true);
  }
}

async function publishLinkedInTargetOnce(bundle: Bundle, force: boolean): Promise<{ remoteId: string; remoteUrl: string; tagResult?: TagResult }> {
  let b = bundle as Bundle;
  const personUrn = String(b.channel.external_id ?? '').trim();
  const orgId = String(b.channel.metadata?.liOrgId ?? '').trim();
  // Post author: picked Company Page when one is set, else the member. Image
  // upload owner must match the author, or LinkedIn 403s the post.
  const author = orgId ? `urn:li:organization:${orgId}` : personUrn;
  if (!author) throw new Error('LinkedIn not connected, re-enable cloud publishing.');
  const token = await ensureToken(b, force);

  // Tagged company pages become `@[Name](urn:li:organization:id)` mentions.
  // LinkedIn's API cannot mention people, so those (and pages it cannot
  // find) stay plain, escaped `@name` text.
  let tagResult: TagResult | undefined;
  const tags = tagsOf(b);
  if (tags.length) {
    const plan = planMentions('linkedin', tags);
    const rendered: Record<string, string> = {};
    for (const t of plan.tags) {
      if (t.kind !== 'org') continue;
      const m = await resolveLinkedInOrg(t.handle, liFetch as unknown as FetchLike, vH(token), LI_API);
      if (m) rendered[t.handle.toLowerCase()] = m;
    }
    b = withMentionText(b, plan, rendered);
    tagResult = tagResultOf(plan, new Set(Object.keys(rendered)));
  }

  const text = fitText(b.target.caption ?? b.post.body ?? '');
  const link = linkArticle(b.target.options, b.post.title);
  // A post carries one kind of content. With an article link, the first photo
  // (if any) becomes the card's thumbnail and the rest are not sent.
  const images = (b.media ?? [])
    .filter((m) => m.kind === 'image')
    .sort((a, z) => a.position - z.position)
    .slice(0, link ? 1 : MAX_IMAGES);
  const videos = (b.media ?? []).filter((m) => m.kind === 'video').sort((a, z) => a.position - z.position);
  const unsupported = (b.media ?? []).filter((m) => m.kind !== 'image' && m.kind !== 'video');
  if (unsupported.length > 0) {
    throw new Error(`LinkedIn can’t send ${unsupported[0].kind} files, only photos or one video.`);
  }
  if (videos.length > 0 && (images.length > 0 || link)) {
    throw new Error('LinkedIn can’t mix a video with photos or a link, send one kind of media.');
  }
  if (videos.length > 1) {
    throw new Error('LinkedIn takes one video per post.');
  }
  if (!text && images.length === 0 && videos.length === 0 && !link) {
    throw new Error('Write something or attach a photo or video, LinkedIn needs one of them.');
  }
  const alt = text.slice(0, 200) || 'Image';
  const urns: string[] = [];
  for (let i = 0; i < images.length; i++) {
    const m = images[i];
    let raw: Buffer;
    try {
      raw = await storageDownload(await storageSign('post-media', m.storage_path));
    } catch (e: any) {
      throw new Error(`Photo ${i + 1}/${images.length}: download failed, ${e?.message ?? 'storage error'}`);
    }
    urns.push(await uploadImage(token, author, raw, mimeFor(m.storage_path, m.mime_type), `Photo ${i + 1}/${images.length}`));
  }
  let videoUrn = '';
  if (videos.length === 1) {
    let totalBytes = Number(videos[0].byte_size ?? 0);
    if (!totalBytes) {
      const head = await storageHeadSize('post-media', videos[0].storage_path).catch(() => null);
      if (!head) throw new Error('Video: could not read its size from storage.');
      totalBytes = head;
    }
    videoUrn = await uploadVideo(token, author, videos[0].storage_path, totalBytes, 'Video');
  }
  const body: Record<string, any> = {
    author,
    commentary: text,
    visibility: 'PUBLIC',
    distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
    lifecycleState: 'PUBLISHED',
    isReshareDisabledByAuthor: false,
  };
  if (link) {
    body.content = { article: { ...link, ...(urns[0] ? { thumbnail: urns[0] } : {}) } };
  } else if (videoUrn) {
    body.content = { media: { id: videoUrn, title: (b.post.title || text.split('\n')[0] || 'Video').slice(0, 200) } };
  } else if (urns.length === 1) {
    body.content = { media: { id: urns[0], altText: alt } };
  } else if (urns.length > 1) {
    body.content = { multiImage: { images: urns.map((id) => ({ id, altText: alt })) } };
  }
  info(`linkedin target ${b.target.id}: ${link ? 'ARTICLE LINK' : videoUrn ? 'VIDEO' : urns.length ? `PHOTOS x${urns.length}` : 'TEXT'}${orgId ? ' (Page)' : ''}`);
  const r = await liFetch(`${LI_API}/rest/posts`, {
    method: 'POST',
    headers: { ...vH(token), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (r.status !== 201) {
    const j: any = await r.json().catch(() => ({}));
    throw new Error(lpubErr(j, r.status, 'LinkedIn post failed.'));
  }
  const remoteId = r.headers.get('x-restli-id') ?? 'linkedin-post';
  return { remoteId, remoteUrl: linkedInPostUrl(remoteId), tagResult };
}

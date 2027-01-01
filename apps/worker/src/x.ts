/**
 * X publish adapter (Wave A). Ports xPublish.ts + xAuth.ts refresh logic:
 * rotating-refresh session (client id travels in channel metadata), simple
 * multipart image upload (≤5 MB, GIFs included), v2 chunked video upload
 * (INIT/APPEND/FINALIZE/STATUS), POST /tweets.
 */
import { readSecret, updateSecret, callRpc, rest } from './db';
import { storageSign, storageDownload, storageChunks, storageHeadSize } from './rest';
import { assertMediaAllowed } from './mediaLimits';
import { info } from './logger';
import { byoOAuthApp } from './oauthApp';
import { env } from './env';

const X_TOKEN_ENDPOINT = 'https://api.x.com/2/oauth2/token';
const X_API = 'https://api.x.com/2';
const X_MEDIA_UPLOAD = 'https://api.x.com/2/media/upload';
const X_MAX_IMAGES = 4;
const X_MAX_TEXT = 280;
const X_IMG_CAP = 5 * 1024 * 1024;
const X_CHUNK_BYTES = 4 * 1024 * 1024; // APPEND segments must stay under 5 MB

interface Bundle {
  target: { id: string; provider: string; caption: string | null; options: any; status: string };
  post: { id: string; title: string; body: string };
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

function xerr(j: any, fallback: string): string {
  const m =
    j?.error_description ||
    (typeof j?.error === 'string' ? j.error : j?.error?.message) ||
    j?.detail ||
    j?.errors?.[0]?.message;
  const base = typeof m === 'string' && m.length > 0 ? m : fallback;
  if (/deplet|exhaust|credit|quota|usage|over.?cap/i.test(base)) {
    return `${base}, X posting quota is out (resets monthly) or needs Basic tier.`;
  }
  return base;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** X puts the real reason for a 403 in the body (duplicate text, locked
 *  account, ...) — surface it, capped, after our own hint. */
function said(j: any): string {
  const d =
    (typeof j?.detail === 'string' && j.detail) ||
    (typeof j?.error_description === 'string' && j.error_description) ||
    (typeof j?.error === 'string' && j.error) ||
    j?.error?.message ||
    j?.errors?.[0]?.message;
  return typeof d === 'string' && d.trim() ? ` X said: "${d.trim().slice(0, 160)}"` : '';
}

/** 403s all look alike at the HTTP level, but the endpoint says which knob to
 *  turn: media.write for uploads, Read+write + quota for POST /2/tweets. */
function refused(url: string, j: any): string {
  if (/\/media\/upload/.test(url)) {
    return `X refused the media upload (403) — the token is missing the media.write scope, or the app is not "Read and write". Reconnect the X channel.${said(j)}`;
  }
  if (/\/tweets\b/.test(url)) {
    return `X refused the post (403) — the app needs "Read and write" permission and posting quota left on its tier. Reconnect the X channel.${said(j)}`;
  }
  return `X refused the request (403) — check the app permissions and tier, then reconnect the X channel.${said(j)}`;
}

async function xjson(url: string, init: RequestInit, fallback: string): Promise<any> {
  const r = await fetch(url, init);
  const j: any = await r.json().catch(() => ({}));
  if (r.status === 401) throw new Error('__EXPIRED__');
  if (r.status === 403) throw new Error(refused(url, j));
  if (r.status === 429) throw new Error('X rate limit hit (429).');
  if (!r.ok) throw new Error(xerr(j, `${fallback} (${r.status})`));
  if (j?.errors?.length) throw new Error(xerr(j, fallback));
  return j;
}

const EXPIRED_MSG = 'X session expired, reconnect this account.';

/** In-flight refresh per channel: concurrent jobs share one refresh. */
const refreshing = new Map<string, Promise<string>>();

/**
 * Live access token for the channel. X refresh tokens are single-use: the
 * first refresh rotates the token and the old one dies on the spot, so two
 * jobs refreshing with the same token at once (publish + stats + comment
 * sync, or the worker and the x-token function the app uses) leave the
 * loser, and often the channel, with a dead session. That was the "posting
 * on X works sometimes" bug. Refreshes are serialised per channel in this
 * process and across processes through a short lease on channel_tokens, and
 * the token row is re-read under the lock, so a refresh someone else just
 * did is reused instead of repeated.
 */
export async function ensureToken(b: Bundle, force = false): Promise<string> {
  const fresh =
    !force && b.secrets.expires_at && Date.parse(b.secrets.expires_at) > Date.now() + 600000;
  if (fresh && b.secrets.access_secret_id) {
    const access = await readSecret(b.secrets.access_secret_id);
    if (access) return access;
  }
  const running = refreshing.get(b.channel.id);
  if (running) return running;
  const p = refreshUnderLease(b, force).finally(() => refreshing.delete(b.channel.id));
  refreshing.set(b.channel.id, p);
  return p;
}

interface TokenState {
  access_token_secret_id: string | null;
  refresh_token_secret_id: string | null;
  expires_at: string | null;
}

async function tokenState(channelId: string): Promise<TokenState | null> {
  const rows = await rest<TokenState[]>(
    `/rest/v1/channel_tokens?channel_id=eq.${encodeURIComponent(channelId)}` +
      '&select=access_token_secret_id,refresh_token_secret_id,expires_at',
  ).catch(() => null);
  return rows?.[0] ?? null;
}

/** Lease from p121; true when held. Before the migration runs the RPC is
 *  missing, and the in-process lock alone still covers the worker. */
async function claimLease(channelId: string): Promise<boolean> {
  try {
    return (await callRpc<boolean>('claim_token_refresh', { p_channel_id: channelId, p_seconds: 30 })) === true;
  } catch {
    return true;
  }
}

async function refreshUnderLease(b: Bundle, force: boolean): Promise<string> {
  // Someone else (the app's x-token call) may be mid-refresh: wait for their
  // lease, up to ~20s, then go on and use whatever they stored.
  let held = await claimLease(b.channel.id);
  for (let i = 0; !held && i < 40; i++) {
    await sleep(500);
    held = await claimLease(b.channel.id);
  }
  try {
    const now = (await tokenState(b.channel.id)) ?? {
      access_token_secret_id: b.secrets.access_secret_id,
      refresh_token_secret_id: b.secrets.refresh_secret_id,
      expires_at: b.secrets.expires_at,
    };
    // A refresh landed after this job loaded its bundle: use it. On a forced
    // refresh (X said 401) only a newer token than the bundle's counts.
    const rotated = now.expires_at !== b.secrets.expires_at;
    const live = now.expires_at && Date.parse(now.expires_at) > Date.now() + 600000;
    if (live && (!force || rotated) && now.access_token_secret_id) {
      const access = await readSecret(now.access_token_secret_id);
      if (access) return access;
    }
    return await refreshWith(b, now);
  } finally {
    if (held) await callRpc('release_token_refresh', { p_channel_id: b.channel.id }).catch(() => {});
  }
}

/** A refusal that says nothing about this account: worth asking again. */
export function xTokenHiccup(status: number, j: any): boolean {
  return status === 429 || status >= 500 || /client id was invalid/i.test(String(j?.error_description ?? ''));
}

async function refreshWith(b: Bundle, s: TokenState): Promise<string> {
  if (!s.refresh_token_secret_id) throw new Error(EXPIRED_MSG);
  const byo = await byoOAuthApp(b.channel.oauth_app_id);
  // The shared app's credentials live in the worker env now; old channels
  // still carry the previous client id in metadata as a fallback.
  const clientId = byo?.id || env('X_CLIENT_ID') || String(b.channel.metadata?.xClientId ?? '');
  const clientSecret = byo?.secret || (!byo ? env('X_CLIENT_SECRET') : '');
  if (!clientId) {
    throw new Error('X channel imported before client-id metadata, reconnect this account.');
  }
  const refresh = await readSecret(s.refresh_token_secret_id);
  if (!refresh) throw new Error(EXPIRED_MSG);
  const body = new URLSearchParams({
    ...(clientSecret ? {} : { client_id: clientId }),
    grant_type: 'refresh_token',
    refresh_token: refresh,
  });
  const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded' };
  if (clientSecret) headers.Authorization = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
  // X's token endpoint now and then refuses a healthy app ("client id was
  // invalid") or answers 5xx; the same request passes seconds later, and the
  // refresh token is not spent by a refused try.
  let j: any = {};
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await sleep(1500 * attempt);
    const r = await fetch(X_TOKEN_ENDPOINT, { method: 'POST', headers, body: body.toString() });
    j = await r.json().catch(() => ({}));
    if (j.access_token || !xTokenHiccup(r.status, j)) break;
    if (attempt === 3) throw new Error('X is not accepting logins right now, try again later.');
  }
  if (!j.access_token) {
    // The token may have been replaced while this request was out (a
    // reconnect re-imported it): one retry with the stored one.
    const again = await tokenState(b.channel.id);
    const latest = again?.refresh_token_secret_id ? await readSecret(again.refresh_token_secret_id) : null;
    if (again && latest && latest !== refresh) return refreshWith(b, again);
    if (j.error === 'invalid_grant' || /token was invalid|expired|revoked/i.test(String(j.error_description ?? ''))) {
      throw new Error(EXPIRED_MSG);
    }
    throw new Error(xerr(j, 'X sign-in failed.'));
  }
  const newAccess = String(j.access_token);
  const newRefresh = String(j.refresh_token || refresh);
  // Refresh first: it is the one that can't be minted again.
  await updateSecret(s.refresh_token_secret_id, newRefresh);
  if (s.access_token_secret_id) await updateSecret(s.access_token_secret_id, newAccess);
  await rest(`/rest/v1/channel_tokens?channel_id=eq.${encodeURIComponent(b.channel.id)}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({
      expires_at: new Date(Date.now() + Number(j.expires_in ?? 7200) * 1000).toISOString(),
      updated_at: new Date().toISOString(),
    }),
  });
  return newAccess;
}

function mimeFor(path: string, declared: string | null): string {
  if (declared) return declared;
  const u = path.toLowerCase().split('?')[0];
  if (u.endsWith('.jpg') || u.endsWith('.jpeg')) return 'image/jpeg';
  if (u.endsWith('.webp')) return 'image/webp';
  if (u.endsWith('.gif')) return 'image/gif';
  return 'image/png';
}

function videoMimeFor(path: string, declared: string | null): string {
  if (declared && declared.startsWith('video/')) return declared;
  const u = path.toLowerCase().split('?')[0];
  if (u.endsWith('.mov')) return 'video/quicktime';
  if (u.endsWith('.webm')) return 'video/webm';
  return 'video/mp4';
}

/** Poll STATUS after FINALIZE until the video finishes processing. */
async function waitVideoReady(mediaId: string, token: string, timeoutMs = 15 * 60 * 1000): Promise<void> {
  const start = Date.now();
  for (;;) {
    const s = await xjson(
      `${X_MEDIA_UPLOAD}?command=STATUS&media_id=${encodeURIComponent(mediaId)}`,
      { headers: { Authorization: `Bearer ${token}` } },
      'X video status failed.',
    );
    const info = s?.data?.processing_info;
    if (!info || info.state === 'succeeded') return;
    if (info.state === 'failed') throw new Error(xerr(info.error, 'X could not process that video.'));
    if (Date.now() - start >= timeoutMs) throw new Error('X is still processing the video, try again in a few minutes.');
    await sleep(Math.min(10000, (Number(info.check_after_secs) || 5) * 1000));
  }
}

/**
 * Video needs the v2 chunked flow: INIT (JSON) → APPEND (one multipart POST
 * per ≤4 MB segment streamed from storage) → FINALIZE → STATUS poll. Only one
 * segment is in memory at a time.
 */
async function uploadVideo(
  totalBytes: number,
  chunks: AsyncGenerator<Buffer>,
  mime: string,
  token: string,
): Promise<string> {
  const init = await xjson(
    `${X_MEDIA_UPLOAD}/initialize`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ media_type: mime, total_bytes: totalBytes, media_category: 'tweet_video' }),
    },
    'X video upload failed.',
  );
  const mediaId = String(init?.data?.id ?? '');
  if (!mediaId) throw new Error(xerr(init, 'X video upload failed.'));

  let segment = 0;
  for await (const chunk of chunks) {
    const form = new FormData();
    form.append('segment_index', String(segment));
    form.append('media', new Blob([Uint8Array.from(chunk)], { type: 'application/octet-stream' }), `chunk${segment}`);
    await xjson(
      `${X_MEDIA_UPLOAD}/${encodeURIComponent(mediaId)}/append`,
      { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form as any },
      'X video upload failed.',
    );
    segment += 1;
  }

  const fin = await xjson(
    `${X_MEDIA_UPLOAD}/${encodeURIComponent(mediaId)}/finalize`,
    { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
    'X video finalize failed.',
  );
  const proc = fin?.data?.processing_info;
  if (proc && proc.state !== 'succeeded') await waitVideoReady(mediaId, token);
  return mediaId;
}

async function uploadImage(buf: Buffer, mime: string, token: string): Promise<string> {
  if (buf.length > X_IMG_CAP) throw new Error('Photo over X’s 5 MB image limit.');
  const form = new FormData();
  // Uint8Array.from copies into a fresh ArrayBuffer, satisfies BlobPart
  // typing across @types/node versions (Buffer<ArrayBufferLike> doesn't).
  form.append('media', new Blob([Uint8Array.from(buf)], { type: mime }), 'sosial');
  form.append('media_category', mime === 'image/gif' ? 'tweet_gif' : 'tweet_image');
  const j = await xjson(
    X_MEDIA_UPLOAD,
    { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form as any },
    'X image upload failed.',
  );
  const mediaId = String(j?.data?.id ?? '');
  if (!mediaId) throw new Error(xerr(j, 'X image upload failed.'));
  const proc = j?.data?.processing_info;
  if (proc && proc.state !== 'succeeded') {
    const start = Date.now();
    for (;;) {
      const s = await xjson(
        `${X_MEDIA_UPLOAD}?command=STATUS&media_id=${encodeURIComponent(mediaId)}`,
        { headers: { Authorization: `Bearer ${token}` } },
        'X media status failed.',
      );
      const st = s?.data?.processing_info;
      if (!st || st.state === 'succeeded') break;
      if (st.state === 'failed') throw new Error(xerr(st.error, 'X could not process that image.'));
      if (Date.now() - start > 60000) throw new Error('X is still processing the image, retry in a minute.');
      await sleep(Math.min(10000, (Number(st.check_after_secs) || 5) * 1000));
    }
  }
  return mediaId;
}

/** POST one tweet. Text is trimmed to the cap here (replies included). */
async function sendTweet(token: string, text: string, mediaIds: string[], replyToId?: string): Promise<string> {
  const t = text.length > X_MAX_TEXT ? text.slice(0, X_MAX_TEXT - 1) + '…' : text;
  const body: Record<string, any> = {};
  if (t) body.text = t;
  if (replyToId) body.reply = { in_reply_to_tweet_id: replyToId };
  if (mediaIds.length) body.media = { media_ids: mediaIds };
  const j = await xjson(
    `${X_API}/tweets`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    'X post failed.',
  );
  if (!j?.data?.id) throw new Error(xerr(j, 'X post failed.'));
  return String(j.data.id);
}

/** X took the first posts of a thread, then refused one. Never retried: a
 *  second run would post the first ones again, and X bills every one of them. */
export class XThreadStopped extends Error {
  constructor(readonly sent: number, total: number, reason: string) {
    super(`X posted the first ${sent} of ${total} posts in this thread, then stopped: ${reason} Delete them on X before you try again.`);
  }
}

export async function publishXTarget(bundle: Bundle): Promise<{ tweetId: string; tweetUrl: string }> {
  const b = bundle as Bundle;
  const text = (b.target.caption ?? b.post.body ?? '').trim();
  const all = (b.media ?? []).sort((a, z) => a.position - z.position);
  const video = all.find((m) => m.kind === 'video');
  if (video && all.some((m) => m.kind !== 'video')) {
    throw new Error('X can’t mix photos and video, attach one or the other.');
  }
  const media = video ? [] : all.slice(0, X_MAX_IMAGES);

  await assertMediaAllowed('x', all, async (m) => {
    if (m.byte_size) return m.byte_size;
    const head = await storageHeadSize('post-media', m.storage_path);
    if (head === null) throw new Error('Media: could not read its size from storage.');
    return head;
  });

  // Manual/auto thread segments from the app. Media rides the head only;
  // replies are text-only and chain via in_reply_to_tweet_id.
  const segments = ((b.target.options?.thread as string[] | undefined) ?? [])
    .map((s) => (s ?? '').trim())
    .filter(Boolean);
  const chain = segments.length > 1 ? segments : null;
  const headText = chain ? chain[0] : text;
  if (!headText && all.length === 0) throw new Error('Nothing to publish, empty text and no media.');
  info(`x target ${b.target.id}: ${chain ? `THREAD ${chain.length}` : video ? '1 video' : `${media.length} image(s)`}`);

  const attempt = async (force: boolean): Promise<{ tweetId: string; tweetUrl: string }> => {
    const token = await ensureToken(b, force);
    const mediaIds: string[] = [];
    if (video) {
      try {
        let size = video.byte_size ?? 0;
        if (!size) {
          const head = await storageHeadSize('post-media', video.storage_path);
          if (head === null) throw new Error('Video: could not read its size from storage.');
          size = head;
        }
        const chunks = storageChunks('post-media', video.storage_path, X_CHUNK_BYTES);
        mediaIds.push(await uploadVideo(size, chunks, videoMimeFor(video.storage_path, video.mime_type), token));
      } catch (e: any) {
        if (String(e?.message ?? '') === '__EXPIRED__' && !force) return attempt(true);
        throw new Error(`Video: ${e?.message ?? 'upload failed'}`);
      }
    }
    for (let i = 0; i < media.length; i++) {
      let raw: Buffer;
      try {
        raw = await storageDownload(await storageSign('post-media', media[i].storage_path));
      } catch (e: any) {
        throw new Error(`Photo ${i + 1}: download failed, ${e?.message ?? 'storage error'}`);
      }
      try {
        mediaIds.push(await uploadImage(raw, mimeFor(media[i].storage_path, media[i].mime_type), token));
      } catch (e: any) {
        if (String(e?.message ?? '') === '__EXPIRED__' && !force) return attempt(true);
        throw new Error(`Photo ${i + 1}/${media.length}: ${e?.message ?? 'upload failed'}`);
      }
    }
    try {
      const tweetId = await sendTweet(token, headText, mediaIds);
      if (chain) {
        let parent = tweetId;
        for (let i = 1; i < chain.length; i++) {
          try {
            parent = await sendTweet(token, chain[i], [], parent);
          } catch (e: any) {
            const why = String(e?.message ?? '') === '__EXPIRED__' ? 'X session expired, reconnect this account.' : String(e?.message ?? 'X post failed.');
            throw new XThreadStopped(i, chain.length, why);
          }
        }
      }
      return { tweetId, tweetUrl: `https://x.com/i/status/${tweetId}` };
    } catch (e: any) {
      if (String(e?.message ?? '') === '__EXPIRED__' && !force) return attempt(true);
      if (String(e?.message ?? '') === '__EXPIRED__') {
        throw new Error('X session expired, reconnect this account.');
      }
      throw e;
    }
  };
  return attempt(false);
}

/**
 * YouTube publish adapter (Wave C). Ports src/utils/ytPublish.ts to the
 * worker: Google OAuth refresh from the Vault-backed token, then a resumable
 * upload (POST metadata → session URL in Location → single PUT of the bytes).
 * YouTube is video-only, photos/text alone throw a clear error instead of
 * silently skipping the channel.
 */
import { readSecret, updateSecret } from './db';
import { storageStream, storageHeadSize, storageSign } from './rest';
import { assertMediaAllowed } from './mediaLimits';
import { env } from './env';
import { info, warn } from './logger';
import { missingClientKeys } from './channelAuth';
import { byoOAuthApp } from './oauthApp';

const YT_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const YT_UPLOAD_API = 'https://www.googleapis.com/upload/youtube/v3';
const YT_MAX_TITLE = 100;
const YT_MAX_DESC = 5000;

type Privacy = 'public' | 'unlisted' | 'private';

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

function yerr(j: any, status: number, fallback: string): string {
  const m =
    j?.error?.message ||
    (typeof j?.error === 'string' ? j.error : undefined) ||
    j?.message;
  const base = typeof m === 'string' && m.length > 0 ? m : fallback;
  if (status === 401) return '__EXPIRED__';
  if (status === 403) {
    if (/quota/i.test(base)) return 'YouTube API quota exhausted for today, uploads reset at midnight Pacific.';
    if (/accessNotConfigured|disabled/i.test(base)) return 'YouTube Data API v3 isn’t enabled on your Google Cloud project.';
    return `${base}, check the API is enabled and your account is a test user.`;
  }
  return `${base} (${status})`;
}

async function patchExpiry(channelId: string, expiresAt: Date): Promise<void> {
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
    body: JSON.stringify({ expires_at: expiresAt.toISOString(), updated_at: new Date().toISOString() }),
  });
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    throw new Error(`patch channel_tokens (${r.status}): ${t.slice(0, 200)}`);
  }
}

/** Google client id/secret: BYO app when the channel has one, else Sosial's. */
async function clientCreds(channel: { oauth_app_id?: string | null }): Promise<{ id: string; secret: string }> {
  const byo = await byoOAuthApp(channel.oauth_app_id);
  if (byo) return { id: byo.id, secret: byo.secret };
  const id = env('YT_CLIENT_ID') || env('GOOGLE_CLIENT_ID');
  const secret = env('YT_CLIENT_SECRET') || env('GOOGLE_CLIENT_SECRET');
  if (!id || !secret) {
    throw missingClientKeys(
      'youtube',
      'YT_CLIENT_ID/YT_CLIENT_SECRET (or GOOGLE_*) missing on the worker, see apps/worker/.env.example',
    );
  }
  return { id, secret };
}

/** Valid access token, refreshing 10 min before expiry (Vault-backed). */
export async function ensureToken(b: Bundle, force = false): Promise<string> {
  const fresh =
    !force && b.secrets.expires_at && Date.parse(b.secrets.expires_at) > Date.now() + 600000;
  if (fresh && b.secrets.access_secret_id) {
    const access = await readSecret(b.secrets.access_secret_id);
    if (access) return access;
  }
  if (!b.secrets.refresh_secret_id) {
    throw new Error('YouTube session expired, reconnect this account.');
  }
  const refresh = await readSecret(b.secrets.refresh_secret_id);
  if (!refresh) throw new Error('YouTube session expired, reconnect this account.');
  const { id, secret } = await clientCreds(b.channel);
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refresh,
    client_id: id,
    client_secret: secret,
  });
  const r = await fetch(YT_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const j: any = await r.json().catch(() => ({}));
  if (!j?.access_token) {
    const msg = String(j?.error_description || j?.error || 'YouTube session expired');
    if (j?.error === 'invalid_grant' || /expired|revoked/i.test(msg)) {
      throw new Error('YouTube session expired, reconnect this account.');
    }
    throw new Error(`YouTube sign-in failed: ${msg}`);
  }
  const newAccess = String(j.access_token);
  const newRefresh = String(j.refresh_token || refresh);
  if (b.secrets.access_secret_id) await updateSecret(b.secrets.access_secret_id, newAccess);
  // Google only returns a refresh token on first consent, keep the old one.
  await updateSecret(b.secrets.refresh_secret_id, newRefresh);
  const expiresIn = Number(j.expires_in) || 3600;
  await patchExpiry(b.channel.id, new Date(Date.now() + expiresIn * 1000));
  return newAccess;
}

function videoMimeFor(path: string, declared: string | null): string {
  if (declared && /^video\//.test(declared)) return declared;
  const u = path.toLowerCase().split('?')[0];
  if (u.endsWith('.mov')) return 'video/quicktime';
  if (u.endsWith('.webm')) return 'video/webm';
  return 'video/mp4';
}

function fit(s: string, max: number): string {
  const t = (s ?? '').trim();
  if (t.length <= max) return t;
  return t.slice(0, max - 1) + '…';
}

/**
 * Resumable upload: init POST → PUT the bytes to the session URL. The body
 * streams straight from storage, a multi-GB video never sits in memory.
 * `totalBytes` must be exact (drives X-Upload-Content-Length and retry
 * accounting); `open` re-opens the stream so a retry after an auth refresh
 * can replay from byte 0.
 */
async function uploadVideo(
  token: string,
  totalBytes: number,
  mime: string,
  title: string,
  description: string,
  privacy: Privacy,
  open: () => Promise<ReadableStream<Uint8Array> | null>,
  extras: { tags?: string[]; categoryId?: string; madeForKids?: boolean; containsSyntheticMedia?: boolean } = {},
): Promise<string> {
  const tags = (extras.tags ?? []).map((t) => String(t).trim()).filter(Boolean).slice(0, 100);
  const init = await fetch(`${YT_UPLOAD_API}/videos?uploadType=resumable&part=snippet,status`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'X-Upload-Content-Type': mime,
      'X-Upload-Content-Length': String(totalBytes),
    },
    body: JSON.stringify({
      snippet: {
        title: fit(title, YT_MAX_TITLE),
        description: fit(description, YT_MAX_DESC),
        categoryId: extras.categoryId || '22',
        ...(tags.length ? { tags } : {}),
      },
      status: {
        privacyStatus: privacy,
        ...(extras.madeForKids !== undefined ? { selfDeclaredMadeForKids: extras.madeForKids } : {}),
        ...(extras.containsSyntheticMedia ? { containsSyntheticMedia: true } : {}),
      },
    }),
  });
  const sessionUrl = init.headers.get('location') ?? '';
  if (!init.ok || !sessionUrl) {
    const j: any = await init.json().catch(() => ({}));
    throw new Error(yerr(j, init.status, 'YouTube upload init failed.'));
  }
  const body = await open();
  if (!body) throw new Error('Video: object vanished from storage mid-upload.');
  const put = await fetch(sessionUrl, {
    method: 'PUT',
    headers: { 'Content-Type': mime, 'Content-Length': String(totalBytes) },
    body: body as any,
    // Node's undici requires duplex:'half' for stream request bodies.
    duplex: 'half',
  } as any);
  const j: any = await put.json().catch(() => ({}));
  if (put.status === 401) throw new Error('__EXPIRED__');
  if (!put.ok || !j?.id) throw new Error(yerr(j, put.status, 'YouTube upload failed.'));
  return String(j.id);
}

/**
 * YouTube's custom thumbnail: one image, JPEG/PNG/WebP, 2 MB max. Best effort
 * by design: the video is already live when this runs, so a refusal (an
 * unverified channel cannot set one) must not fail the post.
 */
async function setThumbnail(token: string, videoId: string, url: string): Promise<void> {
  const r = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`cover fetch ${r.status}`);
  const type = r.headers.get('content-type')?.split(';')[0]?.trim() ?? 'image/jpeg';
  if (!/^image\/(jpeg|png|webp)$/.test(type)) throw new Error(`cover is ${type}, YouTube takes JPEG, PNG or WebP`);
  const bytes = await r.arrayBuffer();
  if (bytes.byteLength > 2 * 1024 * 1024) {
    throw new Error(`cover is ${Math.round(bytes.byteLength / 1024)} KB, YouTube's limit is 2 MB`);
  }
  const up = await fetch(
    `${YT_UPLOAD_API}/thumbnails/set?videoId=${encodeURIComponent(videoId)}&uploadType=media`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': type },
      body: bytes,
    },
  );
  if (!up.ok) {
    const j: any = await up.json().catch(() => ({}));
    throw new Error(yerr(j, up.status, 'YouTube refused the cover image.'));
  }
}

/** Full target publish: token → stream from storage → resumable upload. */
export async function publishYouTubeTarget(bundle: Bundle): Promise<{ videoId: string; videoUrl: string }> {
  const b = bundle as Bundle;
  const video = (b.media ?? [])
    .filter((m) => m.kind === 'video')
    .sort((a, z) => a.position - z.position)[0];
  if (!video) throw new Error('YouTube needs a video, attach one to post here.');
  const caption = (b.target.caption ?? b.post.body ?? '').trim();
  const title = String(b.target.options?.ytTitle ?? '').trim() || caption.split('\n')[0];
  const privacy = (String(b.target.options?.ytPrivacy ?? 'public') as Privacy) ?? 'public';
  const tags = Array.isArray(b.target.options?.ytTags)
    ? (b.target.options.ytTags as unknown[]).map(String)
    : [];
  const categoryId = String(b.target.options?.ytCategoryId ?? '').trim();
  const madeForKids = typeof b.target.options?.ytMadeForKids === 'boolean' ? b.target.options.ytMadeForKids : undefined;
  const containsSyntheticMedia = b.target.options?.ytContainsSyntheticMedia === true;

  await assertMediaAllowed('youtube', [video], async () => {
    if (video.byte_size) return video.byte_size;
    const head = await storageHeadSize('post-media', video.storage_path);
    if (head === null) throw new Error('Video: could not read its size from storage.');
    return head;
  });

  const mime = videoMimeFor(video.storage_path, video.mime_type);
  const open = async (): Promise<ReadableStream<Uint8Array> | null> => {
    const s = await storageStream('post-media', video.storage_path);
    return s?.body ?? null;
  };
  const total = async (): Promise<number> => {
    if (video.byte_size) return video.byte_size;
    const head = await storageHeadSize('post-media', video.storage_path);
    if (head === null) throw new Error('Video: could not read its size from storage.');
    return head;
  };
  info(`youtube target ${b.target.id}: 1 video (${privacy}), streaming`);

  const attempt = async (force: boolean): Promise<{ videoId: string; videoUrl: string }> => {
    const token = await ensureToken(b, force);
    try {
      const videoId = await uploadVideo(
        token,
        await total(),
        mime,
        title || 'Sosial video',
        caption,
        privacy,
        open,
        { tags, categoryId, madeForKids, containsSyntheticMedia },
      );
      // The cover the composer (or the content bot) chose, now that the video
      // has an id. A refusal only logs: the upload itself already succeeded.
      // A stored cover_path is signed just in time; cover_url is the web API's
      // pre-hosted image.
      let cover = '';
      const coverPath = String(b.target.options?.cover_path ?? '');
      if (coverPath) {
        try {
          cover = await storageSign('post-media', coverPath, 600);
        } catch (e) {
          warn(`youtube target ${b.target.id}: cover sign failed, ${e instanceof Error ? e.message : e}`);
        }
      }
      if (!cover) cover = String(b.target.options?.cover_url ?? '');
      if (cover) {
        try {
          await setThumbnail(token, videoId, cover);
          info(`youtube target ${b.target.id}: custom thumbnail set`);
        } catch (e) {
          warn(`youtube target ${b.target.id}: thumbnail skipped, ${e instanceof Error ? e.message : e}`);
        }
      }
      return { videoId, videoUrl: `https://youtu.be/${videoId}` };
    } catch (e: any) {
      if (String(e?.message ?? '') === '__EXPIRED__' && !force) return attempt(true);
      if (String(e?.message ?? '') === '__EXPIRED__') {
        throw new Error('YouTube session expired, reconnect this account.');
      }
      throw e;
    }
  };
  return attempt(false);
}

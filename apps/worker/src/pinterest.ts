/**
 * Pinterest publish adapter. Ports publishPinterest from src/utils/pinPublish.ts:
 * one Pin per image (inline base64, no separate upload step) plus an optional
 * video Pin (/v5/media register → PUT bytes → poll → create), all on the
 * user's default board from channel metadata. Access tokens (~30d) refresh via
 * HTTP Basic (app id:secret), Vault-backed.
 */
import { leasedRefresh } from './tokenLease';
import { readSecret, updateSecret } from './db';
import { storageSign, storageDownload, storageStream, storageHeadSize } from './rest';
import { VIDEO_PLATFORM_MAX_BYTES } from './mediaLimits';
import { env } from './env';
import { info } from './logger';
import { byoOAuthApp } from './oauthApp';

/**
 * Host for pins, boards, media and pin analytics. Apps on Pinterest's Trial
 * access may not create Pins in production ("use API Sandbox instead"), so
 * PIN_SANDBOX=true sends these calls to the sandbox, which has its own boards
 * and pins, visible only to you. Sign-in, token refresh and account reads
 * stay on production either way. Mirrored by the pin-boards edge function
 * and EXPO_PUBLIC_PIN_SANDBOX on mobile.
 */
export function pinSandbox(): boolean {
  return /^(1|true|yes|on)$/i.test(env('PIN_SANDBOX').trim());
}

export function pinContentApi(): string {
  return pinSandbox() ? 'https://api-sandbox.pinterest.com/v5' : 'https://api.pinterest.com/v5';
}

/**
 * Token for those calls. The sandbox does not accept the OAuth (production)
 * token Sosial gets when you connect ("Authentication failed."); it takes a
 * sandbox token generated in the Pinterest developer portal. PIN_SANDBOX_TOKEN
 * is that token, for one account (yours), which is all Trial access allows.
 * Outside sandbox mode the channel's OAuth token is used as before.
 */
export function pinContentToken(oauthToken: string): string {
  const sandboxToken = env('PIN_SANDBOX_TOKEN').trim();
  return pinSandbox() && sandboxToken ? sandboxToken : oauthToken;
}
const PIN_TOKEN_ENDPOINT = 'https://api.pinterest.com/v5/oauth/token';
const MAX_IMAGES = 4;
const MAX_TITLE = 100;
const MAX_DESC = 800;
const MAX_BYTES = 10 * 1024 * 1024; // images must stay under 10 MB
const MAX_VIDEO_BYTES = VIDEO_PLATFORM_MAX_BYTES.pinterest;
/** Media poll ceiling: the Pin create happens once at the end, so a retry
 *  re-uploads but never double-posts. */
const MEDIA_POLL_MS = 3 * 60 * 1000;

interface Bundle {
  target: { id: string; provider: string; caption: string | null; options: any; status: string };
  post: { id: string; title: string; body: string };
  media: { storage_path: string; kind: string; mime_type: string | null; byte_size?: number | null; position: number }[];
  channel: { id: string; external_id: string; instance_url: string | null; metadata: any; oauth_app_id?: string | null };
  secrets: { access_secret_id: string | null; refresh_secret_id: string | null; expires_at: string | null };
}

function perr(j: any, status: number, fallback: string): string {
  const m =
    j?.error_description ||
    (typeof j?.error === 'string' ? j.error : j?.error?.message) ||
    j?.message;
  const base = typeof m === 'string' && m.length > 0 ? m : fallback;
  // Code 3: the login works but was approved without a permission we now ask
  // for (boards:write). Renewing cannot add it, only a new sign-in can.
  if (status === 401 && (j?.code === 3 || /sufficient permissions/i.test(base))) {
    return 'Pinterest did not allow publishing with this login, reconnect Pinterest to approve it.';
  }
  if (status === 401) return 'Pinterest session expired, reconnect Pinterest.';
  if (status === 403) return `${base}, the app may lack a scope or production access; check developers.pinterest.com.`;
  if (status === 429) return 'Pinterest rate limit hit, the job will retry shortly.';
  return `${base} (${status})`;
}

/** Pinterest app credentials: BYO app when the channel has one, else Sosial's. */
async function clientCreds(channel: { oauth_app_id?: string | null }): Promise<{ id: string; secret: string }> {
  const byo = await byoOAuthApp(channel.oauth_app_id);
  if (byo) return { id: byo.id, secret: byo.secret };
  const id = env('PIN_CLIENT_ID') || env('PINTEREST_CLIENT_ID');
  const secret = env('PIN_CLIENT_SECRET') || env('PINTEREST_CLIENT_SECRET');
  if (!id || !secret) {
    throw new Error('Pinterest cloud publishing needs PIN_CLIENT_ID + PIN_CLIENT_SECRET on the worker (see apps/worker/.env.example).');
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
      throw new Error('Pinterest session expired, reconnect this account.');
    }
    const refresh = await readSecret(s.refresh_token_secret_id);
    if (!refresh) throw new Error('Pinterest session expired, reconnect this account.');
    const { id, secret } = await clientCreds(b.channel);
    const r = await fetch(PIN_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`,
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refresh,
        // No scope: the renewed login keeps exactly what the person approved.
      }).toString(),
    });
    const j: any = await r.json().catch(() => ({}));
    if (!j?.access_token) {
      const msg = String(j?.error_description || j?.error || j?.message || `Pinterest token refresh failed (HTTP ${r.status})`);
      // "Authentication failed." is how Pinterest refuses a renewal.
      if (/invalid_grant|invalid_request|expired|unauthorized|authentication failed/i.test(msg)) {
        throw new Error('Pinterest session expired, reconnect Pinterest.');
      }
      throw new Error(`${msg}, will retry.`);
    }
    const newAccess = String(j.access_token);
    const newRefresh = String(j.refresh_token || refresh);
    await updateSecret(s.refresh_token_secret_id, newRefresh);
    if (s.access_token_secret_id) await updateSecret(s.access_token_secret_id, newAccess);
    const rx = Number(j.refresh_token_expires_in);
    await patchExpiry(b.channel.id, new Date(Date.now() + (Number(j.expires_in) || 2592000) * 1000), rx > 0 ? new Date(Date.now() + rx * 1000) : null);
    return newAccess;
  });
}

function fit(s: string, max: number): string {
  const t = (s ?? '').trim();
  if (t.length <= max) return t;
  return t.slice(0, max - 1) + '…';
}

function imageMime(storagePath: string, stored: string | null): string {
  if (/^image\//.test(stored ?? '')) return String(stored);
  const u = String(storagePath ?? '').toLowerCase().split('?')[0];
  if (u.endsWith('.png')) return 'image/png';
  if (u.endsWith('.webp')) return 'image/webp';
  if (u.endsWith('.gif')) return 'image/gif';
  return 'image/jpeg';
}

function videoMime(storagePath: string, stored: string | null): string {
  if (/^video\//.test(stored ?? '')) return String(stored);
  const u = String(storagePath ?? '').toLowerCase().split('?')[0];
  if (u.endsWith('.mov')) return 'video/quicktime';
  if (u.endsWith('.m4v')) return 'video/x-m4v';
  return 'video/mp4';
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** S3 error XML → "Code: Message" (e.g. EntityTooLarge), for a useful job error. */
export function s3Reason(xml: string): string {
  const code = /<Code>([^<]+)<\/Code>/.exec(xml)?.[1] ?? '';
  const msg = /<Message>([^<]+)<\/Message>/.exec(xml)?.[1] ?? '';
  return [code, msg].filter(Boolean).join(': ').slice(0, 160);
}

async function createImagePin(boardId: string, token: string, title: string, description: string, buf: Buffer, mime: string, tag: string, link?: string, aiDisclosures: string[] = []): Promise<string> {
  if (buf.byteLength > MAX_BYTES) {
    throw new Error(`${tag}: over Pinterest’s 10 MB limit.`);
  }
  const r = await fetch(`${pinContentApi()}/pins`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      board_id: boardId,
      ...(link ? { link } : {}),
      ...(aiDisclosures.length ? { ai_disclosures: { values: aiDisclosures } } : {}),
      title: fit(title, MAX_TITLE),
      description: fit(description, MAX_DESC),
      media_source: {
        source_type: 'image_base64',
        content_type: mime,
        data: buf.toString('base64'),
      },
    }),
  });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok || !j?.id) throw new Error(`${tag}: ${perr(j, r.status, 'Pinterest Pin failed.')}`);
  return String(j.id);
}

/** Exported for tests. */
export async function createVideoPin(
  boardId: string,
  token: string,
  title: string,
  description: string,
  buf: Buffer | null,
  mime: string,
  extras: { link?: string; coverImageUrl?: string; coverKeyFrameTime?: number; aiDisclosures?: string[] } = {},
  stream?: { open: () => Promise<ReadableStream<Uint8Array> | null>; byteSize: number },
): Promise<string> {
  if (stream && stream.byteSize > MAX_VIDEO_BYTES) {
    throw new Error(`Video: over ${Math.round(MAX_VIDEO_BYTES / 1048576)} MB, trim or compress it.`);
  }
  if (!stream && !buf) throw new Error('Video: no bytes to upload.');
  const h = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  // 1. register the upload
  const reg: any = await (
    await fetch(`${pinContentApi()}/media`, {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ media_type: 'video' }),
    })
  ).json().catch(() => ({}));
  const mediaId = String(reg?.media_id ?? '');
  const uploadUrl = String(reg?.upload_url ?? '');
  const params = (reg?.upload_parameters ?? {}) as Record<string, string>;
  if (!mediaId || !uploadUrl) {
    throw new Error(`Video: ${perr(reg, 0, 'Pinterest would not start a video upload.')}`);
  }
  // 2. Upload the bytes. upload_url is an S3 POST policy: the signed
  // upload_parameters only validate as fields of a multipart POST (a PUT
  // gets 400), and the file must be the last field. For stored videos build
  // the multipart body as a stream so a multi-GB file never loads in memory.
  const ext = mime === 'video/quicktime' ? 'mov' : 'mp4';
  let up: Response;
  if (stream) {
    const boundary = `----sosial${Date.now().toString(16)}${Math.random().toString(16).slice(2, 10)}`;
    const fields = Object.entries(params)
      .map(([k, v]) => `--${boundary}\r\nContent-Disposition: form-data; name="${k.replace(/["\r\n]/g, '')}"\r\n\r\n${String(v)}\r\n`)
      .join('');
    const prefix = Buffer.from(
      `${fields}--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="video.${ext}"\r\nContent-Type: ${mime}\r\n\r\n`,
      'utf8',
    );
    const suffix = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
    const total = prefix.byteLength + stream.byteSize + suffix.byteLength;
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          controller.enqueue(prefix);
          const reader = (await stream.open())?.getReader();
          if (!reader) {
            controller.error(new Error('Video vanished from storage mid-upload.'));
            return;
          }
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              if (value && value.byteLength) controller.enqueue(value);
            }
          } finally {
            reader.releaseLock();
          }
          controller.enqueue(suffix);
          controller.close();
        } catch (e) {
          controller.error(e);
        }
      },
    });
    up = await fetch(uploadUrl, {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Content-Length': String(total),
      },
      body,
      duplex: 'half',
    } as RequestInit & { duplex: 'half' });
  } else {
    const form = new FormData();
    for (const [k, v] of Object.entries(params)) form.append(k, String(v));
    form.append('file', new Blob([new Uint8Array(buf!) as unknown as BlobPart], { type: mime }), `video.${ext}`);
    up = await fetch(uploadUrl, { method: 'POST', body: form });
  }
  if (!up.ok) {
    const why = s3Reason(await up.text().catch(() => ''));
    throw new Error(`Video: bytes rejected (${up.status}${why ? `, ${why}` : ''}).`);
  }
  // 3. wait for processing
  const start = Date.now();
  let delay = 5000;
  for (;;) {
    const st: any = await (
      await fetch(`${pinContentApi()}/media/${encodeURIComponent(mediaId)}`, {
        headers: { Authorization: `Bearer ${token}` },
      })
    ).json().catch(() => ({}));
    const status = String(st?.status ?? '').toLowerCase();
    if (status === 'succeeded') break;
    if (status === 'failed') throw new Error('Video: Pinterest could not process that video, try MP4 under 15 minutes.');
    if (Date.now() - start > MEDIA_POLL_MS) {
      throw new Error('Video: Pinterest is still processing the video, the job will retry shortly.');
    }
    await sleep(delay);
    delay = Math.min(delay + 2000, 10000);
  }
  // 4. create the Pin from the finished media
  const r = await fetch(`${pinContentApi()}/pins`, {
    method: 'POST',
    headers: h,
    body: JSON.stringify({
      board_id: boardId,
      ...(extras.link ? { link: extras.link } : {}),
      ...(extras.aiDisclosures?.length ? { ai_disclosures: { values: extras.aiDisclosures } } : {}),
      title: fit(title, MAX_TITLE),
      description: fit(description, MAX_DESC),
      // Pinterest refuses a video Pin without a cover (400 "Please provide
      // either cover_image_url or ... cover_image_key_frame_time"). Use a
      // caller-supplied cover when given, else an early frame of the video.
      media_source: {
        source_type: 'video_id',
        media_id: mediaId,
        ...(extras.coverImageUrl
          ? { cover_image_url: extras.coverImageUrl }
          : { cover_image_key_frame_time: extras.coverKeyFrameTime ?? 1 }),
      },
    }),
  });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok || !j?.id) throw new Error(`Video: ${perr(j, r.status, 'Pinterest video Pin failed.')}`);
  return String(j.id);
}

/**
 * Full target publish. Pinterest has no multi-photo post, one Pin per image
 * (same caption, numbered titles) plus a video Pin when attached.
 * Returns the first Pin id + permalink.
 */
/** One forced refresh and one retry when Pinterest refuses the token (401):
 *  the request was refused, so nothing was posted. */
export async function publishPinterestTarget(bundle: Bundle): Promise<{ remoteId: string; remoteUrl: string }> {
  try {
    return await publishPinterestTargetOnce(bundle, false);
  } catch (e: any) {
    if (!/session expired/i.test(String(e?.message ?? ''))) throw e;
    return publishPinterestTargetOnce(bundle, true);
  }
}

async function publishPinterestTargetOnce(bundle: Bundle, force: boolean): Promise<{ remoteId: string; remoteUrl: string }> {
  const b = bundle as Bundle;
  const o = (b.target.options ?? {}) as Record<string, unknown>;
  const boardId = String(o.pinBoardId ?? b.channel.metadata?.pinBoardId ?? '').trim();
  if (!boardId) throw new Error('Pick a Pinterest board in Connect first.');
  const token = pinContentToken(await ensureToken(b, force));

  const caption = (b.target.caption ?? b.post.body ?? '').trim();
  const firstLine = caption.split('\n')[0];
  const titleOverride = typeof o.pinTitle === 'string' ? o.pinTitle.trim() : '';
  const link = typeof o.pinLink === 'string' && /^https?:\/\//i.test(o.pinLink.trim()) ? o.pinLink.trim() : undefined;
  const coverImageUrl = typeof o.pinCoverImageUrl === 'string' && /^https?:\/\//i.test(o.pinCoverImageUrl.trim()) ? o.pinCoverImageUrl.trim() : undefined;
  const coverFrame = typeof o.pinCoverKeyFrameTime === 'number' && Number.isFinite(o.pinCoverKeyFrameTime) ? Math.max(0, o.pinCoverKeyFrameTime) : undefined;
  const aiDisclosures = Array.isArray(o.pinAiDisclosures) ? o.pinAiDisclosures.map(String) : [];
  const images = (b.media ?? [])
    .filter((m) => m.kind === 'image')
    .sort((a, z) => a.position - z.position)
    .slice(0, MAX_IMAGES);
  const video = (b.media ?? [])
    .filter((m) => m.kind === 'video')
    .sort((a, z) => a.position - z.position)[0];
  if (images.length === 0 && !video) {
    throw new Error('Pinterest Pins need a photo or video, attach media first.');
  }
  const ids: string[] = [];
  if (video) {
    let byteSize = Number(video.byte_size ?? 0);
    if (!byteSize) {
      const head = await storageHeadSize('post-media', video.storage_path).catch(() => null);
      if (!head) throw new Error('Video: could not read its size from storage.');
      byteSize = head;
    }
    ids.push(await createVideoPin(
      boardId, token, titleOverride || firstLine || 'Sosial video', caption, null,
      videoMime(video.storage_path, video.mime_type),
      { link, coverImageUrl, coverKeyFrameTime: coverFrame, aiDisclosures },
      {
        byteSize,
        open: async () => (await storageStream('post-media', video.storage_path))?.body ?? null,
      },
    ));
  }
  for (let i = 0; i < images.length; i++) {
    const m = images[i];
    const baseTitle = titleOverride || firstLine;
    const title = images.length > 1 && baseTitle
      ? `${baseTitle} (${i + 1}/${images.length})`
      : baseTitle || 'Sosial Pin';
    let raw: Buffer;
    try {
      raw = await storageDownload(await storageSign('post-media', m.storage_path));
    } catch (e: any) {
      throw new Error(`Photo ${i + 1}/${images.length}: download failed, ${e?.message ?? 'storage error'}`);
    }
    ids.push(await createImagePin(boardId, token, title, caption, raw, imageMime(m.storage_path, m.mime_type), `Photo ${i + 1}/${images.length}`, link, aiDisclosures));
  }
  const first = ids[0] ?? '';
  info(`pinterest target ${b.target.id}: PINS x${ids.length}`);
  return { remoteId: first, remoteUrl: first ? `https://www.pinterest.com/pin/${encodeURIComponent(first)}/` : '' };
}

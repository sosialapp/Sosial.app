/**
 * TikTok Shop calls for the worker: signing, the channel's Shop login, video
 * and photo upload. The web app has the same signing and refresh rules in
 * lib/tiktokShopSign.ts and lib/tiktokShopServer.ts: change both together.
 */
import { createHmac } from 'node:crypto';
import { callRpc, readSecret, rest } from './db';
import { env } from './env';
import { warn } from './logger';
import { storageStream } from './rest';

const API = 'https://open-api.tiktokglobalshop.com';
const AUTH = 'https://auth.tiktok-shops.com/api/v2/token';
const MB = 1024 * 1024;
const EXPIRED_TOKEN = 105002;

export type ShopErrorKind = 'transient' | 'permanent';

/** Carries its own retry rule: TikTok's wording must not decide it. */
export class ShopPostError extends Error {
  constructor(message: string, readonly kind: ShopErrorKind = 'permanent') {
    super(message);
  }
}

/** TikTok answered, and refused. */
export class ShopRefused extends Error {
  constructor(readonly code: number, readonly reason: string) {
    super(`TikTok Shop ${code}: ${reason}`);
  }
}

/** No usable answer: the request may or may not have arrived. */
export class ShopNoAnswer extends Error {}

const RECONNECT = 'The TikTok Shop login ran out. Connect TikTok Shop again in Channels, then retry.';

export function signShopRequest(secret: string, path: string, query: Record<string, string>, body = ''): string {
  const params = Object.keys(query)
    .filter((k) => k !== 'sign' && k !== 'access_token')
    .sort()
    .map((k) => k + query[k])
    .join('');
  return createHmac('sha256', secret).update(secret + path + params + body + secret).digest('hex');
}

function shopApp(): { key: string; secret: string } {
  const key = env('TIKTOK_SHOP_APP_KEY');
  const secret = env('TIKTOK_SHOP_APP_SECRET');
  if (!key || !secret) {
    warn('tiktok_shop: TIKTOK_SHOP_APP_KEY / TIKTOK_SHOP_APP_SECRET missing');
    throw new ShopPostError('Posting with a shop link is not available right now. Try again later.');
  }
  return { key, secret };
}

/** Never put the URL in an error: token calls carry the secret in it. */
async function send(url: string, init: RequestInit, what: string, timeoutMs: number): Promise<any> {
  let r: Response;
  try {
    r = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new ShopNoAnswer(`${what}: no answer`);
  }
  const j: any = await r.json().catch(() => null);
  if (!j || typeof j.code !== 'number') throw new ShopNoAnswer(`${what}: HTTP ${r.status}`);
  if (j.code !== 0) {
    warn(`tiktok_shop ${what}: ${j.code} ${String(j.message ?? '').slice(0, 200)} ${j.request_id ?? ''}`);
    throw new ShopRefused(j.code, String(j.message ?? '').trim());
  }
  return j.data ?? {};
}

/* --------------------------------- login --------------------------------- */

interface LoginRow {
  username: string | null;
  access_token_secret_id: string;
  refresh_token_secret_id: string;
  expires_at: string;
  refresh_expires_at: string | null;
}

export async function shopLoginRow(channelId: string): Promise<LoginRow> {
  const rows = await rest<LoginRow[]>(
    `/rest/v1/tiktok_shop_logins?channel_id=eq.${encodeURIComponent(channelId)}` +
      '&select=username,access_token_secret_id,refresh_token_secret_id,expires_at,refresh_expires_at',
  );
  const row = rows?.[0];
  if (!row) throw new ShopPostError('TikTok Shop is not connected for this account. Connect it in Channels, then retry.');
  if (row.refresh_expires_at && Date.parse(row.refresh_expires_at) <= Date.now()) throw new ShopPostError(RECONNECT);
  return row;
}

async function secretOf(id: string): Promise<string> {
  const v = await readSecret(id);
  if (!v) throw new ShopPostError(RECONNECT);
  return v;
}

const unixIso = (v: unknown): string | null => {
  const n = Number(v);
  return Number.isFinite(n) && n > 1_000_000_000 ? new Date(n * 1000).toISOString() : null;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The channel's Shop token. `rejected` is one TikTok just called expired. */
export async function shopToken(channelId: string, rejected?: string): Promise<string> {
  for (let i = 0; i < 20; i++) {
    const row = await shopLoginRow(channelId);
    if (Date.parse(row.expires_at) > Date.now() + 600_000) {
      const now = await secretOf(row.access_token_secret_id);
      if (now !== rejected) return now;
    }
    if ((await callRpc<boolean>('claim_tiktok_shop_refresh', { p_channel: channelId })) === true) {
      return refreshLogin(channelId, row);
    }
    // The website or another job is refreshing it: use what they store.
    await sleep(1000);
  }
  throw new ShopPostError('TikTok Shop login is still refreshing.', 'transient');
}

async function refreshLogin(channelId: string, row: LoginRow): Promise<string> {
  const release = () =>
    rest(`/rest/v1/tiktok_shop_logins?channel_id=eq.${encodeURIComponent(channelId)}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ refreshing_until: null }),
    }).catch(() => null);
  const app = shopApp();
  let d: any;
  try {
    const qs = new URLSearchParams({
      app_key: app.key,
      app_secret: app.secret,
      refresh_token: await secretOf(row.refresh_token_secret_id),
      grant_type: 'refresh_token',
    });
    d = await send(`${AUTH}/refresh?${qs}`, { method: 'GET' }, 'token refresh', 15_000);
  } catch (e) {
    await release();
    if (e instanceof ShopRefused) throw new ShopPostError(RECONNECT);
    if (e instanceof ShopNoAnswer) throw new ShopPostError('TikTok Shop did not answer.', 'transient');
    throw e;
  }
  const expiresAt = unixIso(d.access_token_expire_in);
  if (typeof d.access_token !== 'string' || !d.access_token || !expiresAt) {
    await release();
    throw new ShopPostError(RECONNECT);
  }
  const stored = await callRpc<boolean>('rotate_tiktok_shop_login', {
    p_channel: channelId,
    p_access_secret_id: row.access_token_secret_id,
    p_access: d.access_token,
    p_refresh: typeof d.refresh_token === 'string' ? d.refresh_token : '',
    p_expires_at: expiresAt,
    p_refresh_expires_at: unixIso(d.refresh_token_expire_in),
  });
  if (stored !== true) throw new ShopPostError('The TikTok Shop login changed meanwhile.', 'transient');
  return d.access_token;
}

/* --------------------------------- calls --------------------------------- */

interface ShopCall {
  path: string;
  /** Extra address parameters; signed. */
  query?: Record<string, string>;
  /** JSON body; signed. */
  json?: unknown;
  /** Multipart body; TikTok leaves it out of the signature. */
  form?: () => FormData;
  timeoutMs?: number;
}

/** One signed call with the channel's login; an expired token is refreshed once. */
export async function shopCall(channelId: string, call: ShopCall): Promise<any> {
  const app = shopApp();
  const once = (token: string) => {
    const body = call.json === undefined ? '' : JSON.stringify(call.json);
    const q: Record<string, string> = { ...call.query, app_key: app.key, timestamp: String(Math.floor(Date.now() / 1000)) };
    q.sign = signShopRequest(app.secret, call.path, q, body);
    return send(
      `${API}${call.path}?${new URLSearchParams(q)}`,
      {
        method: call.json === undefined && !call.form ? 'GET' : 'POST',
        headers: {
          'x-tts-access-token': token,
          // fetch writes the multipart header itself, with its boundary.
          ...(call.form ? {} : { 'content-type': 'application/json' }),
        },
        ...(call.form ? { body: call.form() } : body ? { body } : {}),
      },
      call.path,
      call.timeoutMs ?? 20_000,
    );
  };
  const token = await shopToken(channelId);
  try {
    return await once(token);
  } catch (e) {
    if (!(e instanceof ShopRefused) || e.code !== EXPIRED_TOKEN) throw e;
    return once(await shopToken(channelId, token));
  }
}

/* --------------------------------- upload --------------------------------- */

export const SHOP_VIDEO_MAX = 500 * MB;
const DIRECT_MAX = 10 * MB;
const CHUNK = 20 * MB;
const CHUNK_MIN = 5 * MB;
/** The API the uploaded file is for; TikTok checks permission against it. */
export const POST_VIDEO_PATH = '/affiliate_creator/202607/videos';

/** Byte ranges (end inclusive): 20 MB each, a last piece under 5 MB joins the one before. */
export function shopChunks(size: number): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  for (let start = 0; start < size; start += CHUNK) out.push({ start, end: Math.min(start + CHUNK, size) - 1 });
  const last = out[out.length - 1];
  if (out.length > 1 && last.end - last.start + 1 < CHUNK_MIN) {
    out.pop();
    out[out.length - 1].end = last.end;
  }
  return out;
}

const EXT: Record<string, string> = { 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm' };

/** The type TikTok's upload takes, from the stored type or the file name. */
export function shopVideoType(mime: string | null, path: string): string | null {
  const m = String(mime ?? '').split(';')[0].trim().toLowerCase();
  if (EXT[m]) return m;
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase();
  return Object.keys(EXT).find((k) => EXT[k] === ext) ?? (ext === 'm4v' ? 'video/mp4' : null);
}

/** Bytes start to end (inclusive) of a stored file. */
export async function readRange(bucket: string, path: string, start: number, end: number): Promise<Buffer> {
  const s = await storageStream(bucket, path, { start, end });
  if (!s) throw new ShopPostError('Could not read the file from storage.', 'transient');
  const reader = s.body.getReader();
  const parts: Buffer[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(Buffer.from(value));
  }
  const buf = Buffer.concat(parts);
  if (buf.length !== end - start + 1) throw new ShopPostError('The file was read only partly from storage.', 'transient');
  return buf;
}

/** Hand the video to TikTok Shop; returns its file id. Nothing is posted yet. */
export async function uploadShopVideo(
  channelId: string,
  file: { bucket: string; path: string; size: number; type: string },
): Promise<string> {
  const name = `video.${EXT[file.type]}`;
  if (file.size <= DIRECT_MAX) {
    const buf = await readRange(file.bucket, file.path, 0, file.size - 1);
    const d = await shopCall(channelId, {
      path: '/affiliate_creator/202505/videos/video_files',
      form: () => {
        const f = new FormData();
        f.append('data', new Blob([new Uint8Array(buf)], { type: file.type }), name);
        return f;
      },
      timeoutMs: 90_000,
    });
    const id = String(d?.video_file?.id ?? '');
    if (!id) throw new ShopNoAnswer('video upload: no file id');
    return id;
  }

  const chunks = shopChunks(file.size);
  const init = await shopCall(channelId, {
    path: '/open/202512/file/init',
    json: {
      file_size: file.size,
      file_name: name,
      total_chunk_count: chunks.length,
      file_type: 'video',
      target_path: `[POST]${POST_VIDEO_PATH}`,
    },
  });
  const uploadToken = String(init?.upload_token ?? '');
  const base = String(init?.upload_url ?? '');
  if (!uploadToken || !base.startsWith('https://')) throw new ShopNoAnswer('file init: no upload link');
  const token = await shopToken(channelId);
  let id = '';
  for (let i = 0; i < chunks.length; i++) {
    const url = new URL(base);
    url.searchParams.set('upload_token', uploadToken);
    url.searchParams.set('chunk_num', String(i + 1));
    url.searchParams.set('app_key', shopApp().key);
    const buf = await readRange(file.bucket, file.path, chunks[i].start, chunks[i].end);
    const d = await send(
      url.toString(),
      { method: 'PUT', headers: { 'content-type': file.type, 'x-tts-access-token': token }, body: new Uint8Array(buf) },
      `chunk ${i + 1}/${chunks.length}`,
      90_000,
    );
    id = String(d?.resource_id ?? '');
  }
  if (!id) throw new ShopNoAnswer('video upload: no resource id');
  return id;
}

/** Hand one photo to TikTok Shop; returns the address the post names it by. */
export async function uploadShopPhoto(channelId: string, photo: { buf: Buffer; type: string }): Promise<string> {
  const d = await shopCall(channelId, {
    path: '/affiliate_creator/202511/photos/photo_files',
    form: () => {
      const f = new FormData();
      f.append('data', new Blob([new Uint8Array(photo.buf)], { type: photo.type }), `photo.${photo.type.slice(6).replace('jpeg', 'jpg')}`);
      return f;
    },
    timeoutMs: 60_000,
  });
  const uri = String(d?.photo_file?.photo_uri ?? '');
  if (!uri) throw new ShopNoAnswer('photo upload: no photo uri');
  return uri;
}

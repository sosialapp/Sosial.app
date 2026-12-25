import 'server-only';
import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { presign } from '@/lib/r2Sign';
import { parseListParts, s3Target, type S3Target } from '@/lib/s3Env';
import { publicHostProblem } from '@/lib/publicHost';
import {
  PAYG_DOCUMENT_MAX_BYTES,
  PAYG_IMAGE_MAX_BYTES,
  PAYG_VIDEO_MAX_BYTES,
  formatPaygBytes,
} from './apiPaygMediaLimits';

const SINGLE_PUT_MAX = 100 * 1024 * 1024;
const PART_SIZE = 16 * 1024 * 1024;
/** Whole-request download budget, kept well below the 100 s proxy timeout. */
export const REMOTE_INGEST_BUDGET_MS = 45_000;

function isAbortError(e: unknown): boolean {
  return e instanceof Error && (
    e.name === 'TimeoutError'
    || e.name === 'AbortError'
    || /aborted|timed? ?out/i.test(e.message)
  );
}

/** Documents are stored without their type, so a browser can never open one
 *  as a page on the storage domain. The real type is kept on the row. */
export const DOCUMENT_STORED_MIME = 'application/octet-stream';

const DOCUMENT_EXT: Record<string, string> = {
  'application/pdf': 'pdf', 'application/zip': 'zip', 'text/csv': 'csv', 'text/plain': 'txt', 'audio/mpeg': 'mp3',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
};

/** People see this name in Telegram: what the server calls it, else the URL's. */
export function documentFilename(disposition: string | null, pathname: string, mime: string): string {
  const named = /filename\*?=(?:UTF-8'')?"?([^";]+)/i.exec(disposition ?? '')?.[1]?.trim();
  const name = safeName(named || pathname || 'document');
  const ext = DOCUMENT_EXT[mime];
  return /\.[a-z0-9]{1,8}$/i.test(name) || !ext ? name : `${name}.${ext}`;
}

export function safeName(name: string): string {
  const raw = (name.split('/').pop() ?? '').split('?')[0] || 'media';
  let base = raw;
  try {
    base = decodeURIComponent(raw);
  } catch {
    /* keep the raw segment */
  }
  const cleaned = base.replace(/[^\w.\-]+/g, '_').replace(/^_+|_+$/g, '');
  return (cleaned || 'media').slice(0, 120);
}

/** Checked on every redirect hop, with a DNS lookup (lib/publicHost). */
async function urlProblem(u: URL): Promise<string | null> {
  if (u.protocol !== 'https:') return 'Media URL is not https.';
  if (u.username || u.password) return 'Media URL must not carry credentials.';
  const bad = await publicHostProblem(u.hostname);
  if (bad) return `Media URL ${bad}.`;
  return null;
}

function objectPath(target: S3Target, storagePath: string): string {
  return `${target.basePath}/${target.bucket}/post-media/${storagePath}`.replace(/\/{2,}/g, '/');
}

function sign(
  target: S3Target,
  method: 'GET' | 'PUT' | 'POST' | 'DELETE' | 'HEAD',
  storagePath: string,
  query: Record<string, string> = {},
  expires = 3600,
): string {
  return presign({
    method,
    protocol: target.protocol,
    host: target.host,
    path: objectPath(target, storagePath),
    query,
    accessKeyId: target.accessKeyId,
    secretAccessKey: target.secretAccessKey,
    region: target.region,
    expires,
  });
}

async function fetchRemote(url: string, signal: AbortSignal): Promise<{ ok: true; res: Response; finalUrl: URL } | { ok: false; error: string }> {
  let current: URL;
  try {
    current = new URL(url);
  } catch {
    return { ok: false, error: 'Media URL is not valid.' };
  }
  for (let hop = 0; hop < 5; hop += 1) {
    const bad = await urlProblem(current);
    if (bad) return { ok: false, error: bad };
    let res: Response;
    try {
      res = await fetch(current, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'Accept-Encoding': 'identity' },
        signal,
      });
    } catch (e) {
      if (isAbortError(e)) return { ok: false, error: 'Media download timed out.' };
      return { ok: false, error: 'Media download failed.' };
    }
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get('location');
      await res.body?.cancel().catch(() => {});
      if (!loc) return { ok: false, error: 'Media redirect had no location.' };
      try {
        current = new URL(loc, current);
      } catch {
        return { ok: false, error: 'Media redirect was not a valid URL.' };
      }
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return { ok: false, error: `Media download failed (HTTP ${res.status}).` };
    }
    return { ok: true, res, finalUrl: current };
  }
  return { ok: false, error: 'Media URL redirected too many times.' };
}

async function listUploadParts(target: S3Target, storagePath: string, uploadId: string): Promise<{ partNumber: number; etag: string }[]> {
  const out: { partNumber: number; etag: string }[] = [];
  let marker: number | null = null;
  for (let page = 0; page < 20; page += 1) {
    const url = sign(
      target,
      'GET',
      storagePath,
      { uploadId, ...(marker ? { 'part-number-marker': String(marker) } : {}) },
      300,
    );
    const res = await fetch(url);
    if (!res.ok) throw new Error('Storage could not list uploaded parts.');
    const { parts, next } = parseListParts(await res.text());
    out.push(...parts);
    if (!next) break;
    marker = next;
  }
  return out;
}

export interface IngestedMedia<K = 'image' | 'video'> {
  ok: true;
  mediaId: string;
  kind: K;
  mime: string;
  byteSize: number;
}

export interface IngestError {
  ok: false;
  error: string;
}

export interface IngestOptions {
  url: string;
  workspaceId: string;
  userId: string;
  maxVideoBytes?: number;
  maxImageBytes?: number;
  expectedType?: 'image' | 'video' | 'gif';
  timeoutMs?: number;
  label: string;
}

/**
 * Download a public media URL and stream it into the private post-media store
 * via S3 multipart, then create the media_assets row. Memory stays bounded to
 * one part, so videos up to 10 GB do not load into the Node heap.
 */
export async function ingestRemoteMedia(admin: SupabaseClient, opts: IngestOptions): Promise<IngestedMedia | IngestError>;
export async function ingestRemoteMedia(
  admin: SupabaseClient,
  opts: Omit<IngestOptions, 'expectedType'> & { expectedType: 'document' },
): Promise<IngestedMedia<'document'> | IngestError>;
export async function ingestRemoteMedia(
  admin: SupabaseClient,
  opts: Omit<IngestOptions, 'expectedType'> & { expectedType?: 'image' | 'video' | 'gif' | 'document' },
): Promise<IngestedMedia<'image' | 'video' | 'document'> | IngestError> {
  const target = s3Target(process.env);
  if (!target) return { ok: false, error: 'Media storage is not configured.' };
  const budget = opts.timeoutMs === undefined
    ? REMOTE_INGEST_BUDGET_MS
    : Math.min(opts.timeoutMs, REMOTE_INGEST_BUDGET_MS);
  if (!Number.isFinite(budget) || budget <= 0) {
    return { ok: false, error: 'Media download timed out.' };
  }
  const signal = AbortSignal.timeout(budget);
  const got = await fetchRemote(opts.url, signal);
  if (!got.ok) return { ok: false, error: got.error };
  const { res, finalUrl } = got;

  const mime = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  const document = opts.expectedType === 'document';
  if (document && mime === 'text/html' && !/\.html?$/i.test(finalUrl.pathname)) {
    await res.body?.cancel().catch(() => {});
    return { ok: false, error: 'the URL returned a web page, not a file.' };
  }
  if (!document && !/^(image|video)\//.test(mime)) {
    await res.body?.cancel().catch(() => {});
    return { ok: false, error: `Unsupported media type (${mime || 'unknown'}).` };
  }
  const kind: 'image' | 'video' | 'document' = document ? 'document' : mime.startsWith('video/') ? 'video' : 'image';
  const storedMime = document ? DOCUMENT_STORED_MIME : mime;
  if (opts.expectedType === 'video' && kind !== 'video') {
    await res.body?.cancel().catch(() => {});
    return { ok: false, error: `type is video, but the URL returned ${mime}.` };
  }
  if ((opts.expectedType === 'image' || opts.expectedType === 'gif') && kind !== 'image') {
    await res.body?.cancel().catch(() => {});
    return { ok: false, error: `type is ${opts.expectedType}, but the URL returned ${mime}.` };
  }
  if (!res.body) return { ok: false, error: 'Media download returned no data.' };

  const uploadCap = kind === 'document' ? PAYG_DOCUMENT_MAX_BYTES : kind === 'video' ? PAYG_VIDEO_MAX_BYTES : PAYG_IMAGE_MAX_BYTES;
  const targetCap = kind === 'document' ? PAYG_DOCUMENT_MAX_BYTES : kind === 'video'
    ? Math.min(opts.maxVideoBytes ?? PAYG_VIDEO_MAX_BYTES, PAYG_VIDEO_MAX_BYTES)
    : Math.min(opts.maxImageBytes ?? PAYG_IMAGE_MAX_BYTES, PAYG_IMAGE_MAX_BYTES);
  const fileCap = Math.min(uploadCap, targetCap);
  const full = 'Not enough storage left on this plan.';
  let remaining: number | null = null;
  try {
    const [usedRes, limitRes] = await Promise.all([
      admin.rpc('workspace_storage_used', { p_workspace_id: opts.workspaceId }),
      admin.rpc('workspace_storage_limit', { p_workspace_id: opts.workspaceId }),
    ]);
    const usedRaw = usedRes.data;
    const limitRaw = limitRes.data;
    if (limitRaw !== null && limitRaw !== undefined && usedRaw !== null && usedRaw !== undefined) {
      const used = Number(usedRaw);
      const limit = Number(limitRaw);
      if (Number.isFinite(used) && Number.isFinite(limit) && limit >= 0) {
        remaining = Math.max(0, limit - used);
      }
    }
  } catch {
    /* quota RPC absent: keep the file-size cap */
  }
  const maxBytes = remaining === null ? fileCap : Math.min(fileCap, remaining);
  const declaredRaw = Number(res.headers.get('content-length') ?? '');
  const declared = Number.isFinite(declaredRaw) && declaredRaw > 0 ? declaredRaw : null;
  if (declared !== null && declared > fileCap) {
    await res.body.cancel().catch(() => {});
    return { ok: false, error: `Media file is larger than ${formatPaygBytes(fileCap)}.` };
  }
  if (declared !== null && remaining !== null && declared > remaining) {
    await res.body.cancel().catch(() => {});
    return { ok: false, error: full };
  }

  const mediaId = randomUUID();
  const env = (process.env.MEDIA_ENV || 'prod').replace(/[^\w-]/g, '') || 'prod';
  const fallbackExt = kind === 'video' ? 'mp4' : (mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg');
  const filename = document
    ? documentFilename(res.headers.get('content-disposition'), finalUrl.pathname, mime)
    : safeName(finalUrl.pathname) || `${kind}.${fallbackExt}`;
  const storagePath = `${env}/${opts.workspaceId}/${mediaId}/${filename}`;
  const abortMultipart = async (uploadId: string) => {
    await fetch(sign(target, 'DELETE', storagePath, { uploadId }, 300), { method: 'DELETE' }).catch(() => null);
  };

  let totalBytes = 0;
  let uploadError: string | null = null;
  let multipartUploadId: string | null = null;
  try {
    if (declared !== null && declared <= SINGLE_PUT_MAX) {
      const putUrl = sign(target, 'PUT', storagePath, {}, 3600);
      const put = await fetch(putUrl, {
        method: 'PUT',
        headers: {
          'Content-Type': storedMime,
          'Content-Length': String(declared),
        },
        body: res.body as unknown as BodyInit,
        duplex: 'half',
        signal,
      } as RequestInit & { duplex: 'half' });
      await put.arrayBuffer().catch(() => null);
      if (!put.ok) throw new Error(`Storage rejected the upload (${put.status}).`);
      totalBytes = declared;
    } else {
      const create = await fetch(sign(target, 'POST', storagePath, { uploads: '' }, 3600), {
        method: 'POST',
        headers: { 'Content-Type': storedMime },
        signal,
      });
      const xml = await create.text().catch(() => '');
      const uploadId = /<UploadId>([^<]+)<\/UploadId>/.exec(xml)?.[1] ?? '';
      if (!create.ok || !uploadId) throw new Error(`Storage could not start the upload (${create.status}).`);
      multipartUploadId = uploadId;
      const parts: { partNumber: number; etag: string }[] = [];
      let partNumber = 0;
      const uploadPart = async (buf: Buffer) => {
        partNumber += 1;
        const url = sign(
          target,
          'PUT',
          storagePath,
          { partNumber: String(partNumber), uploadId },
          3600,
        );
        const put = await fetch(url, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: new Uint8Array(buf),
          signal,
        });
        await put.arrayBuffer().catch(() => null);
        if (!put.ok) throw new Error(`Storage rejected part ${partNumber} (${put.status}).`);
        parts.push({ partNumber, etag: put.headers.get('etag') ?? '' });
      };
      const reader = res.body.getReader();
      let pending: Buffer[] = [];
      let pendingLen = 0;
      const push = async (chunk: Uint8Array) => {
        let buf = Buffer.from(chunk);
        while (buf.length > 0) {
          const room = PART_SIZE - pendingLen;
          const take = Math.min(room, buf.length);
          if (take > 0) {
            pending.push(buf.subarray(0, take));
            pendingLen += take;
            totalBytes += take;
          }
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => {});
            throw new Error(
              remaining !== null && fileCap > remaining
                ? full
                : `Media file is larger than ${formatPaygBytes(fileCap)}.`,
            );
          }
          if (pendingLen >= PART_SIZE) {
            await uploadPart(Buffer.concat(pending));
            pending = [];
            pendingLen = 0;
          }
          buf = buf.subarray(take);
        }
      };
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength) await push(value);
      }
      if (pendingLen > 0) {
        await uploadPart(Buffer.concat(pending));
        pending = [];
        pendingLen = 0;
      }
      if (totalBytes === 0) throw new Error('Media file is empty.');
      let sent = parts;
      if (sent.some((p) => !p.etag)) {
        const listed = await listUploadParts(target, storagePath, uploadId);
        if (listed.length !== sent.length) throw new Error('Storage did not return the uploaded parts.');
        sent = listed;
      }
      const completeXml = `<CompleteMultipartUpload>${sent
        .sort((a, b) => a.partNumber - b.partNumber)
        .map((p) => `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${p.etag.replace(/[<>&]/g, '')}</ETag></Part>`)
        .join('')}</CompleteMultipartUpload>`;
      const done = await fetch(sign(target, 'POST', storagePath, { uploadId }, 3600), {
        method: 'POST',
        headers: { 'Content-Type': 'application/xml' },
        body: completeXml,
        signal,
      });
      const doneText = await done.text().catch(() => '');
      if (!done.ok || /<Error>/.test(doneText)) throw new Error('Storage could not finish the upload.');
      multipartUploadId = null;
    }
  } catch (e) {
    await res.body?.cancel().catch(() => {});
    if (multipartUploadId) await abortMultipart(multipartUploadId);
    uploadError = isAbortError(e)
      ? 'Media download timed out.'
      : e instanceof Error ? e.message : 'Could not copy the media file.';
  }
  if (uploadError) return { ok: false, error: uploadError };

  const { error: insErr } = await admin.from('media_assets').insert({
    id: mediaId,
    workspace_id: opts.workspaceId,
    uploaded_by: opts.userId,
    storage_path: storagePath,
    storage_backend: 'r2',
    kind,
    mime_type: mime || storedMime,
    byte_size: totalBytes,
    original_filename: filename.slice(0, 255),
    status: 'ready',
  });
  if (insErr) {
    await fetch(sign(target, 'DELETE', storagePath, {}, 300), { method: 'DELETE' }).catch(() => null);
    return { ok: false, error: `Could not create the media record: ${insErr.message}` };
  }
  return { ok: true, mediaId, kind, mime: mime || storedMime, byteSize: totalBytes };
}

/** Turn an uploaded temporary media object into a permanent media_assets row. */
export async function materializeTempMedia<K extends 'image' | 'video' | 'document'>(
  admin: SupabaseClient,
  opts: {
    workspaceId: string;
    userId: string;
    temp: { kind: K; mime_type: string; storage_path: string; byte_size: number };
  },
): Promise<IngestedMedia<K> | IngestError> {
  const mediaId = randomUUID();
  const { error } = await admin.from('media_assets').insert({
    id: mediaId,
    workspace_id: opts.workspaceId,
    uploaded_by: opts.userId,
    storage_path: opts.temp.storage_path,
    storage_backend: 'r2',
    kind: opts.temp.kind,
    mime_type: opts.temp.mime_type,
    byte_size: opts.temp.byte_size,
    original_filename: safeName(opts.temp.storage_path),
    status: 'ready',
  });
  if (error) return { ok: false, error: `Could not create the media record: ${error.message}` };
  return {
    ok: true,
    mediaId,
    kind: opts.temp.kind,
    mime: opts.temp.mime_type,
    byteSize: opts.temp.byte_size,
  };
}

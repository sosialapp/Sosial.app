import 'server-only';
import { presign } from '@/lib/r2Sign';
import { parseListParts, s3Target, type S3Target } from '@/lib/s3Env';

/**
 * Direct-to-storage uploads for API and MCP clients: the server signs
 * links and the client sends the bytes straight to R2/S3, so files up to the
 * 10 GB video ceiling never pass through Node.
 *
 * Up to ~5 GB the client gets one PUT link (the S3/R2 single-request
 * ceiling). Above that it gets a multipart upload: one signed link per part,
 * in order. Either way the client then calls the matching "complete" step,
 * which finishes the multipart upload server-side (no ETags needed from the
 * client) and reports the stored size.
 */

const MiB = 1024 * 1024;
/** R2's single PUT ceiling is 5 GiB minus 5 MiB; keep a margin. */
export const SINGLE_PUT_MAX = 5 * 1024 * MiB - 64 * MiB;
const MIN_PART = 64 * MiB;
const MAX_PARTS = 1000;
const TTL = 3600;

export type DirectUploadInfo =
  | { method: 'PUT'; url: string; headers: Record<string, string>; expiresIn: number }
  | {
      method: 'PUT';
      mode: 'multipart';
      partSize: number;
      parts: { partNumber: number; url: string }[];
      expiresIn: number;
      note: string;
    };

export function objectPath(target: S3Target, storagePath: string): string {
  return `${target.basePath}/${target.bucket}/post-media/${storagePath}`.replace(/\/{2,}/g, '/');
}

function signObject(
  target: S3Target,
  method: 'GET' | 'PUT' | 'POST' | 'DELETE' | 'HEAD',
  storagePath: string,
  query: Record<string, string> = {},
  expires = TTL,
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

/** Part size so a file of `bytes` needs at most MAX_PARTS parts, in whole MiB. */
export function partSizeFor(bytes: number): number {
  const raw = Math.max(MIN_PART, Math.ceil(bytes / MAX_PARTS));
  return Math.ceil(raw / MiB) * MiB;
}

/** Sign the upload: one PUT link, or a multipart upload for big files. */
export async function startDirectUpload(
  target: S3Target,
  storagePath: string,
  mime: string,
  bytes: number,
): Promise<DirectUploadInfo> {
  if (bytes <= SINGLE_PUT_MAX) {
    return { method: 'PUT', url: signObject(target, 'PUT', storagePath), headers: { 'Content-Type': mime }, expiresIn: TTL };
  }
  const res = await fetch(signObject(target, 'POST', storagePath, { uploads: '' }, 300), {
    method: 'POST',
    headers: { 'Content-Type': mime },
  });
  const xml = await res.text().catch(() => '');
  const uploadId = /<UploadId>([^<]+)<\/UploadId>/.exec(xml)?.[1] ?? '';
  if (!res.ok || !uploadId) throw new Error(`Storage could not start the upload (${res.status}).`);
  const partSize = partSizeFor(bytes);
  const count = Math.ceil(bytes / partSize);
  const parts = Array.from({ length: count }, (_, i) => ({
    partNumber: i + 1,
    url: signObject(target, 'PUT', storagePath, { partNumber: String(i + 1), uploadId }),
  }));
  return {
    method: 'PUT',
    mode: 'multipart',
    partSize,
    parts,
    expiresIn: TTL,
    note: `Split the file into ${count} pieces of ${partSize} bytes (the last one smaller) and PUT piece N to parts[N-1].url, then call complete.`,
  };
}

async function openUploadIds(target: S3Target, storagePath: string): Promise<string[]> {
  const key = `post-media/${storagePath}`;
  const url = presign({
    method: 'GET',
    protocol: target.protocol,
    host: target.host,
    path: `${target.basePath}/${target.bucket}`.replace(/\/{2,}/g, '/'),
    query: { uploads: '', prefix: key },
    accessKeyId: target.accessKeyId,
    secretAccessKey: target.secretAccessKey,
    region: target.region,
    expires: 300,
  });
  const res = await fetch(url).catch(() => null);
  if (!res?.ok) return [];
  const xml = await res.text();
  const ids: string[] = [];
  for (const m of xml.matchAll(/<Upload>([\s\S]*?)<\/Upload>/g)) {
    const k = /<Key>([^<]*)<\/Key>/.exec(m[1])?.[1];
    const id = /<UploadId>([^<]*)<\/UploadId>/.exec(m[1])?.[1];
    if (k === key && id) ids.push(id);
  }
  return ids;
}

async function listParts(target: S3Target, storagePath: string, uploadId: string) {
  const out: { partNumber: number; etag: string }[] = [];
  let marker: number | null = null;
  for (let page = 0; page < 20; page += 1) {
    const url = signObject(target, 'GET', storagePath, { uploadId, ...(marker ? { 'part-number-marker': String(marker) } : {}) }, 300);
    const res = await fetch(url);
    if (!res.ok) throw new Error('Storage could not list the uploaded parts.');
    const { parts, next } = parseListParts(await res.text());
    out.push(...parts);
    if (!next) break;
    marker = next;
  }
  return out;
}

export type FinishResult =
  | { ok: true; size: number; contentType: string | null }
  | { ok: false; missing: true; message: string }
  | { ok: false; missing: false; message: string };

/**
 * The file is in storage: finish a multipart upload if one is open, then
 * report its size. `missing` means nothing has arrived yet.
 */
export async function finishDirectUpload(target: S3Target, storagePath: string): Promise<FinishResult> {
  const head = async () => fetch(signObject(target, 'HEAD', storagePath, {}, 120), { method: 'HEAD' }).catch(() => null);
  let h = await head();
  if (!h?.ok) {
    for (const uploadId of await openUploadIds(target, storagePath)) {
      const parts = await listParts(target, storagePath, uploadId);
      if (!parts.length) {
        return { ok: false, missing: true, message: 'No parts have arrived yet. PUT each part to its link first.' };
      }
      const nums = parts.map((p) => p.partNumber).sort((a, b) => a - b);
      if (nums.some((n, i) => n !== i + 1)) {
        return { ok: false, missing: true, message: `Part ${nums.findIndex((n, i) => n !== i + 1) + 1} is missing. PUT every part, then call complete again.` };
      }
      const xml = `<CompleteMultipartUpload>${parts
        .sort((a, b) => a.partNumber - b.partNumber)
        .map((p) => `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${p.etag.replace(/[<>&]/g, '')}</ETag></Part>`)
        .join('')}</CompleteMultipartUpload>`;
      const done = await fetch(signObject(target, 'POST', storagePath, { uploadId }, 300), {
        method: 'POST',
        headers: { 'Content-Type': 'application/xml' },
        body: xml,
      });
      const text = await done.text().catch(() => '');
      if (!done.ok || /<Error>/.test(text)) {
        const code = /<Code>([^<]+)<\/Code>/.exec(text)?.[1];
        return {
          ok: false,
          missing: false,
          message: code === 'EntityTooSmall'
            ? 'A part is too small. Every part except the last must be exactly partSize bytes.'
            : 'Storage could not finish the upload. Try complete again.',
        };
      }
      break;
    }
    h = await head();
  }
  if (!h?.ok) {
    return { ok: false, missing: true, message: 'The file has not arrived yet. Upload it to the link first (links last one hour).' };
  }
  const size = Number(h.headers.get('content-length') ?? '0');
  if (!size) return { ok: false, missing: false, message: 'The uploaded file is empty.' };
  return { ok: true, size, contentType: h.headers.get('content-type') };
}

/** The first `n` bytes of an object (a ranged GET), for file-type sniffing; null on failure. */
export async function objectHead(target: S3Target, storagePath: string, n = 64): Promise<Uint8Array | null> {
  try {
    const r = await fetch(signObject(target, 'GET', storagePath, {}, 120), {
      headers: { Range: `bytes=0-${n - 1}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) return null;
    return new Uint8Array(await r.arrayBuffer()).slice(0, n);
  } catch {
    return null;
  }
}

/** Delete an object (a rejected upload). Best effort. */
export async function deleteObject(target: S3Target, storagePath: string): Promise<void> {
  await fetch(signObject(target, 'DELETE', storagePath, {}, 120), { method: 'DELETE' }).catch(() => null);
}

/** Presigned GET for one post-media object on the media store, or null when
 *  no S3-compatible store is configured (legacy Supabase Storage). */
export function presignedPostMediaGet(storagePath: string, expires = 600): string | null {
  const target = s3Target();
  return target ? signObject(target, 'GET', storagePath, {}, expires) : null;
}

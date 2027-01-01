/**
 * The media store: any S3-compatible service (Supabase Storage's S3 endpoint,
 * Cloudflare R2, AWS S3, MinIO, Backblaze B2 ...), set with S3_ENDPOINT,
 * S3_REGION, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY and S3_BUCKET (the older
 * R2_* names still work). Objects live in ONE bucket (default `sosial-media`)
 * under prefixes that mirror the old bucket names:
 *   post-media/<storage_path>   (private, presigned GET/PUT)
 *   blog-media/<path>           (public, S3_PUBLIC_URL)
 *
 * Reads prefer this store and fall back to the Supabase Storage buckets, so
 * files from before the store was set up still load (rest.ts).
 */
import { Readable } from 'node:stream';
import { S3Client, HeadObjectCommand, DeleteObjectCommand, PutObjectCommand, GetObjectCommand, AbortMultipartUploadCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { env } from './env';

let client: S3Client | null = null;
let bucketName = 'sosial-media';

/** S3_ENDPOINT, or the R2 endpoint when only the older R2_ACCOUNT_ID is set. */
function endpoint(): string {
  const explicit = env('S3_ENDPOINT').trim().replace(/\/+$/, '');
  if (explicit) return explicit;
  const account = env('R2_ACCOUNT_ID').trim();
  return account ? `https://${account}.r2.cloudflarestorage.com` : '';
}
const accessKeyId = () => env('S3_ACCESS_KEY_ID') || env('R2_ACCESS_KEY_ID');
const secretAccessKey = () => env('S3_SECRET_ACCESS_KEY') || env('R2_SECRET_ACCESS_KEY');

/** True when the media store is set up (endpoint and both keys). */
export function r2Configured(): boolean {
  return Boolean(endpoint() && accessKeyId() && secretAccessKey());
}

function r2(): S3Client {
  if (!client) {
    bucketName = env('S3_BUCKET') || env('R2_BUCKET', 'sosial-media');
    client = new S3Client({
      region: env('S3_REGION', 'auto'),
      endpoint: endpoint(),
      // <endpoint>/<bucket>/<key>: works on every S3-compatible service,
      // including ones without per-bucket hostnames (MinIO, Supabase).
      forcePathStyle: true,
      // Only send checksums when an operation needs one; several
      // S3-compatible services reject the SDK's default extra checksums.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      credentials: { accessKeyId: accessKeyId(), secretAccessKey: secretAccessKey() },
    });
  }
  return client;
}

/** Logical bucket + path → R2 object key (prefix mirrors the old bucket). */
export function r2Key(bucket: string, path: string): string {
  return `${bucket}/${path}`;
}

/** Public URL for a public-prefix object (blog media, thumbnails). */
export function r2PublicUrl(key: string): string {
  const base = (env('S3_PUBLIC_URL') || env('R2_PUBLIC_URL')).replace(/\/+$/, '');
  return base ? `${base}/${key}` : '';
}

// HEAD results are memoised per process: the worker is long-running and publish
// asks for the same asset across retries. Capped so a huge run cannot leak.
const known = new Map<string, boolean>();
const KNOWN_MAX = 10_000;

/** Does the object exist in R2? (cached; false on any error, incl. missing). */
export async function r2Has(key: string): Promise<boolean> {
  const cached = known.get(key);
  if (cached !== undefined) return cached;
  let exists = false;
  try {
    await r2().send(new HeadObjectCommand({ Bucket: bucketName, Key: key }));
    exists = true;
  } catch {
    exists = false;
  }
  if (known.size >= KNOWN_MAX) known.clear();
  known.set(key, exists);
  return exists;
}

/** Presigned PUT for a direct browser/native upload. */
export function r2PutUrl(key: string, contentType: string, expiresIn = 600): Promise<string> {
  return getSignedUrl(
    r2(),
    new PutObjectCommand({ Bucket: bucketName, Key: key, ContentType: contentType }),
    { expiresIn },
  );
}

/** Direct server-side PUT (small payloads: converted images, scratch files). */
export async function r2PutObject(key: string, body: Buffer, contentType: string): Promise<void> {
  await r2().send(new PutObjectCommand({ Bucket: bucketName, Key: key, Body: body, ContentType: contentType }));
}

/** A whole (small) object, or null when it is not there. */
export async function r2GetObject(key: string): Promise<Buffer | null> {
  try {
    const out = await r2().send(new GetObjectCommand({ Bucket: bucketName, Key: key }));
    return out.Body ? Buffer.from(await out.Body.transformToByteArray()) : null;
  } catch (e: any) {
    if (e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404) return null;
    throw e;
  }
}

/** Presigned GET for a private object. */
export function r2GetUrl(key: string, expiresIn = 300): Promise<string> {
  return getSignedUrl(r2(), new GetObjectCommand({ Bucket: bucketName, Key: key }), { expiresIn });
}

/** Delete an object. R2 treats a missing key as success, so this is idempotent. */
export async function r2Remove(key: string): Promise<void> {
  await r2().send(new DeleteObjectCommand({ Bucket: bucketName, Key: key }));
}

/** The first page (up to 1000) of object keys under a prefix. */
export async function r2ListKeys(prefix: string): Promise<string[]> {
  const store = r2(); // also sets bucketName
  const out = await store.send(new ListObjectsV2Command({ Bucket: bucketName, Prefix: prefix }));
  return (out.Contents ?? []).map((o) => String(o.Key ?? '')).filter(Boolean);
}

/** Size of an object in bytes, or null when it isn't there. Also warms the
 *  existence cache so a following r2Has() doesn't re-HEAD. */
export async function r2HeadSize(key: string): Promise<number | null> {
  try {
    const head = await r2().send(new HeadObjectCommand({ Bucket: bucketName, Key: key }));
    if (known.size >= KNOWN_MAX) known.clear();
    known.set(key, true);
    return typeof head.ContentLength === 'number' ? head.ContentLength : null;
  } catch {
    if (known.size >= KNOWN_MAX) known.clear();
    known.set(key, false);
    return null;
  }
}

/** Normalize any body (WHATWG ReadableStream, Node Readable, or web ReadableStream)
 *  into a WHATWG ReadableStream. The AWS SDK can hand back a bare Node stream in
 *  its default (non-node-http-handler) mode; those have no getReader(). */
export function asWebStream(body: unknown): ReadableStream<Uint8Array> {
  const b = body as any;
  if (typeof b?.getReader === 'function') return b as ReadableStream<Uint8Array>;
  if (typeof b?.[Symbol.asyncIterator] === 'function') {
    return Readable.toWeb(b as NodeJS.ReadableStream) as ReadableStream<Uint8Array>;
  }
  throw new Error('storage body is not a readable stream');
}

export interface R2ObjectStream {
  /** Body as an SDK stream. Node's Readable (a bare Node body stream when R2
   *  hands back the raw response) is NOT a WHATWG ReadableStream, so callers
   *  must normalize it via asWebStream before calling getReader(). */
  body: ReadableStream<Uint8Array> | NodeJS.ReadableStream;
  /** Bytes delivered by this stream (the range length, or the full size). */
  contentLength: number;
  /** Total object size when known (from ContentRange on a ranged GET). */
  totalSize?: number;
  /** Byte range actually returned, when the caller asked for one. */
  range?: { start: number; end: number };
  contentType?: string;
}

/** Open a byte range of a private object as a stream, the publishing path for
 *  large videos. `end` is inclusive (S3/R2 semantics). Never buffers. */
export async function r2Stream(
  key: string,
  range?: { start: number; end?: number },
): Promise<R2ObjectStream | null> {
  const Range = range
    ? `bytes=${Math.max(0, Math.floor(range.start))}-${range.end === undefined ? '' : Math.floor(range.end)}`
    : undefined;
  try {
    const out = await r2().send(new GetObjectCommand({ Bucket: bucketName, Key: key, Range }));
    if (!out.Body) return null;
    const contentLength = out.ContentLength ?? 0;
    let totalSize: number | undefined;
    const cr = out.ContentRange;
    if (cr) {
      const m = /bytes\s+\d+-\d+\/(\d+)/.exec(cr);
      if (m) totalSize = Number(m[1]);
    }
    return {
      body: out.Body as ReadableStream<Uint8Array>,
      contentLength,
      totalSize: totalSize ?? (range ? undefined : contentLength),
      range: range
        ? { start: range.start, end: range.end ?? range.start + contentLength - 1 }
        : undefined,
      contentType: out.ContentType,
    };
  } catch {
    return null;
  }
}

/** Abort a stray multipart upload (used to reclaim parts from failed sessions). */
export async function r2AbortMultipart(key: string, uploadId: string): Promise<void> {
  try {
    await r2().send(new AbortMultipartUploadCommand({ Bucket: bucketName, Key: key, UploadId: uploadId }));
  } catch {
    // Best-effort: an already-aborted or completed upload is fine.
  }
}

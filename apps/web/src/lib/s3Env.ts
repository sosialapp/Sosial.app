/**
 * Where media and sold files are kept: any S3-compatible service. The same
 * settings are read by the web app, the worker and the edge `media` function.
 *
 *   S3_ENDPOINT           https://<ref>.supabase.co/storage/v1/s3 (Supabase Storage),
 *                         https://<account>.r2.cloudflarestorage.com, https://s3.<region>.amazonaws.com,
 *                         https://<your MinIO>, Backblaze B2, Wasabi, DigitalOcean Spaces ...
 *   S3_REGION             the service's region (default "auto", which is right for R2)
 *   S3_ACCESS_KEY_ID      access key with read/write on the bucket
 *   S3_SECRET_ACCESS_KEY
 *   S3_BUCKET             default "sosial-media"
 *
 * The older R2_* names still work: R2_ACCOUNT_ID stands for the R2 endpoint.
 * Objects are addressed path style (<endpoint>/<bucket>/<key>), which every
 * one of the services above accepts.
 */
export interface S3Target {
  protocol: 'http:' | 'https:';
  /** host[:port], as signed. */
  host: string;
  /** Path in front of the bucket ('' for most services, '/storage/v1/s3' for Supabase). */
  basePath: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}

type Env = Record<string, string | undefined>;

export function s3Endpoint(env: Env): string {
  const explicit = (env.S3_ENDPOINT ?? '').trim().replace(/\/+$/, '');
  if (explicit) return explicit;
  const account = (env.R2_ACCOUNT_ID ?? '').trim();
  return account ? `https://${account}.r2.cloudflarestorage.com` : '';
}

/** The configured store, or null when storage is not set up. */
export function s3Target(env: Env = process.env): S3Target | null {
  const endpoint = s3Endpoint(env);
  const accessKeyId = (env.S3_ACCESS_KEY_ID || env.R2_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (env.S3_SECRET_ACCESS_KEY || env.R2_SECRET_ACCESS_KEY || '').trim();
  if (!endpoint || !accessKeyId || !secretAccessKey) return null;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  return {
    protocol: url.protocol,
    host: url.host,
    basePath: url.pathname.replace(/\/+$/, ''),
    bucket: (env.S3_BUCKET || env.R2_BUCKET || 'sosial-media').trim(),
    region: (env.S3_REGION || 'auto').trim(),
    accessKeyId,
    secretAccessKey,
  };
}

/**
 * One page of an S3 ListParts reply. Completing a multipart upload needs each
 * part's ETag; browsers only see it when the store's CORS rules expose the
 * header, so the server lists the parts itself when the browser could not.
 */
export function parseListParts(xml: string): { parts: { partNumber: number; etag: string }[]; next: number | null } {
  const parts: { partNumber: number; etag: string }[] = [];
  for (const m of xml.matchAll(/<Part>([\s\S]*?)<\/Part>/g)) {
    const n = /<PartNumber>(\d+)<\/PartNumber>/.exec(m[1])?.[1];
    const etag = /<ETag>([^<]*)<\/ETag>/.exec(m[1])?.[1];
    if (n && etag) parts.push({ partNumber: Number(n), etag: etag.replace(/&quot;/g, '"').replace(/&#34;/g, '"') });
  }
  const marker = /<NextPartNumberMarker>(\d+)<\/NextPartNumberMarker>/.exec(xml)?.[1];
  const next = /<IsTruncated>true<\/IsTruncated>/.test(xml) && marker ? Number(marker) : null;
  return { parts, next };
}

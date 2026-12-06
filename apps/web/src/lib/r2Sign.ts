import { createHash, createHmac } from 'node:crypto';

/**
 * AWS Signature V4 query signing (presigned URLs) for any S3-compatible
 * service (Supabase Storage, R2, AWS S3, MinIO ...), with no SDK. Pure apart from the clock, so tests can pin the date and check
 * it against Amazon's published example.
 *
 * Only `host` is signed and the payload is UNSIGNED-PAYLOAD, so a browser can
 * PUT any body with any content type to the URL, and the server can call any
 * S3 operation (POST ?uploads, DELETE, ...) by fetching a presigned URL.
 */

export interface SignInput {
  method: 'GET' | 'PUT' | 'POST' | 'DELETE' | 'HEAD';
  /** Defaults to https. */
  protocol?: 'http:' | 'https:';
  /** host[:port] */
  host: string;
  /** The path after the host, starting with '/', not yet encoded. */
  path: string;
  query?: Record<string, string>;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  /** Seconds the URL stays valid (1 to 604800). */
  expires: number;
  /** Defaults to now. */
  date?: Date;
}

/** RFC 3986 encoding, as SigV4 wants it. */
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const encPath = (p: string) => p.split('/').map(enc).join('/');
const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
const hmac = (key: Buffer | string, s: string) => createHmac('sha256', key).update(s, 'utf8').digest();

export function presign(i: SignInput): string {
  const d = i.date ?? new Date();
  const amzDate = d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, ''); // 20130524T000000Z
  const day = amzDate.slice(0, 8);
  const scope = `${day}/${i.region}/s3/aws4_request`;
  const params: Record<string, string> = {
    ...(i.query ?? {}),
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${i.accessKeyId}/${scope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(Math.max(1, Math.min(604800, Math.floor(i.expires)))),
    'X-Amz-SignedHeaders': 'host',
  };
  const query = Object.keys(params)
    .sort()
    .map((k) => `${enc(k)}=${enc(params[k])}`)
    .join('&');
  const path = encPath(i.path);
  const canonical = [i.method, path, query, `host:${i.host}`, '', 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${i.secretAccessKey}`, day), i.region), 's3'), 'aws4_request');
  const signature = createHmac('sha256', key).update(toSign, 'utf8').digest('hex');
  return `${i.protocol ?? 'https:'}//${i.host}${path}?${query}&X-Amz-Signature=${signature}`;
}

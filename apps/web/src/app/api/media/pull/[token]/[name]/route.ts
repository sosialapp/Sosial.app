import { supabaseAdmin } from '@/lib/supabase/admin';
import { presign } from '@/lib/r2Sign';
import { s3Target } from '@/lib/s3Env';
import { verifyPull } from '@/lib/mediaPull';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = Promise<{ token: string; name: string }>;

/** Presigned GET on the S3-compatible media store, or null without one. */
function presignedPostMediaGet(storagePath: string, expires: number): string | null {
  const t = s3Target();
  if (!t) return null;
  return presign({
    method: 'GET',
    protocol: t.protocol,
    host: t.host,
    path: `${t.basePath}/${t.bucket}/post-media/${storagePath}`.replace(/\/{2,}/g, '/'),
    accessKeyId: t.accessKeyId,
    secretAccessKey: t.secretAccessKey,
    region: t.region,
    expires,
  });
}

/** Media store first, then Supabase Storage. */
async function fetchObject(path: string, method: 'GET' | 'HEAD', range: string | null): Promise<Response | null> {
  const headers: Record<string, string> = range ? { Range: range } : {};
  const store = presignedPostMediaGet(path, 600);
  if (store) {
    const r = await fetch(store, { method, headers });
    if (r.ok || r.status === 206) return r;
  }
  const { data } = await supabaseAdmin().storage.from('post-media').createSignedUrl(path, 600);
  if (!data?.signedUrl) return null;
  const r = await fetch(data.signedUrl, { method, headers });
  return r.ok || r.status === 206 ? r : null;
}

/**
 * GET /api/media/pull/<token>/<name>
 * Streams one private post-media object to a network that downloads it
 * itself and accepts only our verified domain (TikTok Business). The token
 * is minted by the worker (apps/worker/src/mediaPull.ts) and expires. The
 * bytes are streamed, never redirected: TikTok refuses 3xx answers.
 */
async function serve(req: Request, params: Params, method: 'GET' | 'HEAD') {
  const { token } = await params;
  const claim = verifyPull(process.env.SUPABASE_SERVICE_ROLE_KEY ?? '', token);
  if (!claim) return new Response('Not found', { status: 404 });
  const upstream = await fetchObject(claim.p, method, req.headers.get('range')).catch(() => null);
  if (!upstream) return new Response('Not found', { status: 404 });
  const headers = new Headers({ 'Cache-Control': 'private, no-store', 'Accept-Ranges': 'bytes' });
  for (const h of ['content-type', 'content-length', 'content-range', 'last-modified', 'etag']) {
    const v = upstream.headers.get(h);
    if (v) headers.set(h, v);
  }
  return new Response(method === 'HEAD' ? null : upstream.body, { status: upstream.status, headers });
}

export function GET(req: Request, { params }: { params: Params }) {
  return serve(req, params, 'GET');
}

export function HEAD(req: Request, { params }: { params: Params }) {
  return serve(req, params, 'HEAD');
}

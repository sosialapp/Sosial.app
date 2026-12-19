import { createHmac } from 'node:crypto';
import { env, required } from './env';

/**
 * Signed pull link on your site (WORKER_SITE_URL) for one private post-media object, for
 * networks that only download from a domain verified with them (TikTok
 * Business). The web route /api/media/pull/<token>/<name> checks the token
 * and streams the object (no redirect: TikTok refuses 3xx).
 * KEEP IN STEP with apps/web/src/lib/mediaPull.ts.
 */
export function signPull(secret: string, claim: { p: string; e: number }): string {
  const body = Buffer.from(JSON.stringify(claim), 'utf8').toString('base64url');
  const sig = createHmac('sha256', secret).update(`media-pull:${body}`).digest('base64url');
  return `${body}.${sig}`;
}

export function pullUrl(storagePath: string, name: string, ttlSec: number): string {
  const base = (env('MEDIA_PULL_BASE') || env('WORKER_SITE_URL')).replace(/\/+$/, '');
  if (!base) throw new Error('Set WORKER_SITE_URL (or MEDIA_PULL_BASE) so TikTok Business can pull media from your verified domain.');
  const token = signPull(required('WORKER_SERVICE_ROLE_KEY'), {
    p: storagePath,
    e: Math.floor(Date.now() / 1000) + ttlSec,
  });
  return `${base}/api/media/pull/${token}/${encodeURIComponent(name)}`;
}

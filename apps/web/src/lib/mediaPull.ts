import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Pull links for networks that download media themselves and only from a
 * domain verified with them (TikTok Business). The worker signs
 * `/api/media/pull/<token>/<name>` on your site, the route streams the
 * private post-media object. Token = base64url(JSON {p, e}) + "." + HMAC.
 * KEEP IN STEP with apps/worker/src/mediaPull.ts.
 */
export interface PullClaim {
  /** post-media storage path. */
  p: string;
  /** Expiry, unix seconds. */
  e: number;
}

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url');
const mac = (secret: string, body: string) => createHmac('sha256', secret).update(`media-pull:${body}`).digest('base64url');

export function signPull(secret: string, claim: PullClaim): string {
  const body = b64(JSON.stringify(claim));
  return `${body}.${mac(secret, body)}`;
}

/** The claim when the token is genuine, unexpired and names a sane path. */
export function verifyPull(secret: string, token: string, nowSec = Math.floor(Date.now() / 1000)): PullClaim | null {
  if (!secret) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const want = Buffer.from(mac(secret, body));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  let claim: PullClaim;
  try {
    claim = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as PullClaim;
  } catch {
    return null;
  }
  if (typeof claim?.p !== 'string' || typeof claim?.e !== 'number') return null;
  if (claim.e < nowSec) return null;
  if (!claim.p || claim.p.includes('..') || claim.p.startsWith('/')) return null;
  return claim;
}

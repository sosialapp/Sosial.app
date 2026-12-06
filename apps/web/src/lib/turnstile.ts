import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Cloudflare Turnstile is enabled only when both keys are configured. The
 * public key lets the sign-in form draw the widget; the secret verifies the
 * token and signs the short-lived "human" cookie the OAuth callback checks.
 */
export const TURNSTILE_COOKIE = 'sosial_human';
export const TURNSTILE_MAX_AGE = 30 * 60;

export function turnstileEnabled(): boolean {
  return !!(process.env.TURNSTILE_SECRET_KEY && process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY);
}

function sign(exp: number): string {
  return createHmac('sha256', process.env.TURNSTILE_SECRET_KEY ?? '')
    .update(`human:${exp}`)
    .digest('base64url');
}

/** The cookie value for a verification that just succeeded. */
export function humanCookie(): { name: string; value: string; maxAge: number } {
  const exp = Date.now() + TURNSTILE_MAX_AGE * 1000;
  return { name: TURNSTILE_COOKIE, value: `${exp}.${sign(exp)}`, maxAge: TURNSTILE_MAX_AGE };
}

/** True when the request carries a fresh, correctly signed human cookie. */
export function hasHumanCookie(request: Request): boolean {
  if (!turnstileEnabled()) return true;
  const raw = (request.headers.get('cookie') ?? '')
    .split(/;\s*/)
    .find((c) => c.startsWith(`${TURNSTILE_COOKIE}=`))
    ?.slice(TURNSTILE_COOKIE.length + 1);
  if (!raw) return false;
  const [expText, sig] = raw.split('.');
  const exp = Number(expText);
  if (!Number.isFinite(exp) || exp < Date.now()) return false;
  const expected = sign(exp);
  const a = Buffer.from(sig ?? '');
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

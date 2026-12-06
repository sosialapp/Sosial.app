import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * The sign-up bot check (Cloudflare Turnstile or hCaptcha) is enabled only
 * when both keys are configured. The public key lets the sign-in form draw the
 * widget; the secret verifies the token and signs the short-lived "human"
 * cookie the OAuth callback checks. CAPTCHA_* names first, the older
 * TURNSTILE_* names still work.
 */
export const TURNSTILE_COOKIE = 'sosial_human';
export const TURNSTILE_MAX_AGE = 30 * 60;

export const captchaProvider = (): 'turnstile' | 'hcaptcha' =>
  process.env.NEXT_PUBLIC_CAPTCHA_PROVIDER === 'hcaptcha' ? 'hcaptcha' : 'turnstile';
export const captchaSecret = () => process.env.CAPTCHA_SECRET_KEY || process.env.TURNSTILE_SECRET_KEY || '';
const captchaSiteKey = () => process.env.NEXT_PUBLIC_CAPTCHA_SITE_KEY || process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || '';

/** Where each provider checks a token (both take secret, response, remoteip). */
export const CAPTCHA_VERIFY_URL = {
  turnstile: 'https://challenges.cloudflare.com/turnstile/v0/siteverify',
  hcaptcha: 'https://api.hcaptcha.com/siteverify',
} as const;

export function turnstileEnabled(): boolean {
  return !!(captchaSecret() && captchaSiteKey());
}

function sign(exp: number): string {
  return createHmac('sha256', captchaSecret())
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

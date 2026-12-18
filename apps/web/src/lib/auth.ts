/**
 * Shared OAuth helpers (pure, safe to unit-test in node).
 *
 * Web Google sign-in lands on /auth/callback, which exchanges ?code for a
 * session cookie. NEXT_PUBLIC_SITE_URL pins the redirect target so preview
 * deploys and production agree; local dev falls back to the current origin.
 */

/** Absolute /auth/callback URL Supabase should return to after OAuth. The API
 *  portal keeps its session cookie on its api. host instead of the main host. */
export function callbackUrl(origin: string): string {
  const current = origin.trim().replace(/\/+$/, '');
  let host = '';
  try {
    host = new URL(current).hostname.toLowerCase();
  } catch {
    /* non-URL origin: fall through to env */
  }
  if (host.startsWith('api.')) return `${current}/auth/callback`;
  const raw = (process.env.NEXT_PUBLIC_SITE_URL || '').trim();
  const base = (raw || current).replace(/\/+$/, '');
  return `${base}/auth/callback`;
}

/** User-facing message for /login?error=<code>. Null means no banner. */
export function oauthErrorMessage(code: string | null | undefined): string | null {
  if (!code) return null;
  if (code === 'oauth') return 'Google sign-in was interrupted before it finished. Please try again.';
  if (code === 'bot') return 'We could not verify that sign-in. Please complete the bot check and try again.';
  if (code === 'confirm') return 'That confirmation link expired or was already used. If you already confirmed, just sign in.';
  return 'Something went wrong signing you in. Please try again.';
}

/** Only allow same-origin relative paths, blocks open-redirect via ?next=. */
export function safeNextPath(next: string | null | undefined): string {
  if (next && next.startsWith('/') && !next.startsWith('//')) return next;
  return '/dashboard';
}

export type SignupSource = 'app' | 'api';

/** Normalize a signup source query/metadata value, or null when absent/unknown. */
export function normalizeSignupSource(value: string | null | undefined): SignupSource | null {
  const v = String(value ?? '').trim().toLowerCase();
  if (v === 'api' || v === 'app') return v;
  return null;
}

/** Default source for OAuth callbacks that arrive without an explicit source. */
export function signupSourceForOrigin(origin: string): SignupSource {
  try {
    const host = new URL(origin).hostname.toLowerCase();
    if (host.startsWith('api.')) return 'api';
  } catch {
    /* fall through */
  }
  return 'app';
}

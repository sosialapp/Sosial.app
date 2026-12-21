import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { normalizeSignupSource, safeNextPath, signupSourceForOrigin } from '@/lib/auth';
import { publicOrigin } from '@/lib/site';
import { hasHumanCookie, turnstileEnabled } from '@/lib/turnstile';

/** An account this young was created by this sign-in. */
const NEW_ACCOUNT_MS = 10 * 60 * 1000;

/** OAuth/PKCE + email-confirm landing, exchanges the ?code for a session cookie. */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  // Self-hosted, request.url carries the container's bind address.
  const origin = publicOrigin(request);
  const code = searchParams.get('code');
  const next = safeNextPath(searchParams.get('next'));
  // mode=confirm marks inbox "Confirm email address" links so a stale link
  // gets an email-specific message on /login instead of the Google one.
  const errCode = searchParams.get('mode') === 'confirm' ? 'confirm' : 'oauth';
  // Google sign-ins must have solved the Cloudflare check in this browser.
  // Email confirmation links and password-reset links are exempt (the check
  // happened at sign-up, and the inbox link can arrive much later).
  if (errCode === 'oauth' && next !== '/auth/reset' && turnstileEnabled() && !hasHumanCookie(request)) {
    return NextResponse.redirect(`${origin}/login?error=bot`);
  }
  if (code) {
    const sb = await createClient();
    const { data, error } = await sb.auth.exchangeCodeForSession(code);
    if (!error) {
      const user = data?.user;
      const created = user?.created_at ? Date.parse(user.created_at) : NaN;
      // An inbox confirmation link is the first sign-in however old the row is.
      const isNew =
        errCode === 'confirm' || (Number.isFinite(created) && Date.now() - created < NEW_ACCOUNT_MS);
      // Password recovery goes straight to the reset form. Everyone else lands
      // where they were headed — a brand-new account starts by picking channels.
      const dest = isNew && (next === '/dashboard' || next === '/') ? '/start' : next;
      return NextResponse.redirect(`${origin}${dest}`);
    }
    // Operator log: the user only sees the friendly banner, this says why
    // (a missing PKCE cookie, a code used twice, a reused tab...).
    console.warn(`[auth/callback] ${errCode}: code exchange failed: ${error.message}`);
  } else {
    // Supabase Auth came back without a code: it says why in error /
    // error_description (Google refused the client secret, the redirect URL
    // isn't allowed, the user cancelled...).
    const why = searchParams.get('error_description') || searchParams.get('error') || 'no code returned';
    console.warn(`[auth/callback] ${errCode}: ${why.slice(0, 300)}`);
  }
  // Keep where they were headed (a team invite), e.g. when the confirmation
  // link opened in another browser and they have to sign in by hand.
  const keep = next === '/dashboard' ? '' : `&next=${encodeURIComponent(next)}`;
  return NextResponse.redirect(`${origin}/login?error=${errCode}${keep}`);
}

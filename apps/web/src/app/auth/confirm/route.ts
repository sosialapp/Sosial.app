import { NextResponse } from 'next/server';
import type { EmailOtpType } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { safeNextPath } from '@/lib/auth';
import { publicOrigin } from '@/lib/site';

const TYPES = new Set<EmailOtpType>(['invite', 'magiclink', 'signup', 'email', 'recovery', 'email_change']);

/** `next` may be a path or (from the Auth email template's {{ .RedirectTo }})
 *  a full URL: keep only its path, so this never redirects off-site. */
function nextPath(raw: string | null): string {
  if (raw && /^https?:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      return safeNextPath(u.pathname + u.search);
    } catch {
      return safeNextPath(null);
    }
  }
  return safeNextPath(raw);
}

/**
 * Email link landing (token_hash flow). Verifies the one-time token on the
 * server and writes the session cookie, so the next page sees the right user.
 * Team invites use it: Supabase's own /verify link hands the session back in
 * a #fragment the server never sees, which left an invited user signed out
 * (or still signed in as someone else) on /invite/<token>. A link that fails
 * (used, expired) still lands on `next`, where the user can sign in.
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const origin = publicOrigin(request);
  const tokenHash = searchParams.get('token_hash');
  const type = searchParams.get('type') as EmailOtpType | null;
  const next = nextPath(searchParams.get('next'));

  if (tokenHash && type && TYPES.has(type)) {
    const sb = await createClient();
    // On success this replaces any other account signed in on this browser.
    const { error } = await sb.auth.verifyOtp({ token_hash: tokenHash, type });
    if (error) console.warn(`[auth/confirm] ${type}: ${error.message}`);
    // A new teammate: join the team right now, then choose a password.
    else if (type === 'invite' && next.startsWith('/invite/')) {
      return NextResponse.redirect(`${origin}/api${next.split('?')[0]}?new=1`);
    }
  }
  return NextResponse.redirect(`${origin}${next}`);
}

import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { publicOrigin } from '@/lib/site';
import { safeNextPath } from '@/lib/auth';

/** POST-only sign-out so it can be a plain form button. Clears the session
 *  cookie server-side (client-side signOut alone can leave the SSR cookie).
 *  Lands the user back on the marketing site, not the login screen, unless
 *  the form sends `next` ("Switch account" on the AI-app connect page): then
 *  it goes to /login and on to that same-origin path. */
export async function POST(request: Request) {
  const sb = await createClient();
  await sb.auth.signOut();
  const form = await request.formData().catch(() => null);
  const rawNext = form?.get('next');
  if (typeof rawNext === 'string' && rawNext) {
    const login = new URL('/login', publicOrigin(request));
    login.searchParams.set('next', safeNextPath(rawNext));
    return NextResponse.redirect(login, { status: 303 });
  }
  const home = new URL('/', publicOrigin(request));
  return NextResponse.redirect(home, { status: 303 });
}

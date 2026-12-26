import { NextResponse, type NextRequest } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import { isGated, needsSession } from '@/lib/authRoutes';
import { DEFAULT_LOCALE, LOCALE_COOKIE, isPublicLocale } from '@/lib/i18n/locales';
import { LOCALE_HEADER, isLocalizedPath, splitLocalePath } from '@/lib/i18n/routing';
import { publicOrigin } from '@/lib/site';
import { INVITE_COOKIE, inviteTokenFromPath, isInviteToken } from '@/lib/invite';

/** A redirect target on the address people actually use. Self-hosted, nextUrl
 *  can carry the server's own bind address (https://0.0.0.0:3000), so a
 *  cloned nextUrl sent browsers there. Keeps the query string. */
function publicUrl(request: NextRequest, pathname: string): URL {
  return new URL(`${pathname}${request.nextUrl.search}`, publicOrigin(request));
}

/** Locale-prefixed public URLs (lib/i18n/routing): /es/pricing renders
 *  /pricing in Spanish via a request header, and remembers the choice in the
 *  locale cookie so the next unprefixed page follows it. /en/… and prefixes
 *  on untranslated pages redirect to the one unprefixed URL. */
function routeLocale(request: NextRequest): NextResponse | null {
  const { locale, path } = splitLocalePath(request.nextUrl.pathname);
  if (!locale) return null;
  const url = request.nextUrl.clone();
  url.pathname = path;
  if (locale === DEFAULT_LOCALE || !isPublicLocale(locale) || !isLocalizedPath(path)) {
    return NextResponse.redirect(publicUrl(request, path), 308);
  }
  const headers = new Headers(request.headers);
  headers.set(LOCALE_HEADER, locale);
  const response = NextResponse.rewrite(url, { request: { headers } });
  if (request.cookies.get(LOCALE_COOKIE)?.value !== locale) {
    response.cookies.set(LOCALE_COOKIE, locale, { path: '/', maxAge: 31536000, sameSite: 'lax' });
  }
  return response;
}

/** Refreshes the Supabase session cookie for gated app routes and gates them
 *  behind sign-in. No-ops (rather than crashing) when env is missing so the
 *  login page can explain the setup state. */
export async function middleware(request: NextRequest) {
  // One host per site: www.<your domain> duplicates the apex, so it
  // redirects permanently instead of serving a second copy to crawlers.
  const host = request.headers.get('host') ?? '';
  if (host.startsWith('www.')) {
    return NextResponse.redirect(`https://${host.slice(4)}${request.nextUrl.pathname}${request.nextUrl.search}`, 308);
  }

  // Link pages (p184): <site>/@handle renders /u/handle. Next can't name
  // a folder "@handle" (that's parallel-route syntax), hence the rewrite.
  const linkPage = /^\/@([a-zA-Z0-9][a-zA-Z0-9_.]{1,28}[a-zA-Z0-9_])\/?$/.exec(request.nextUrl.pathname);
  if (linkPage) {
    const url = request.nextUrl.clone();
    url.pathname = `/u/${linkPage[1].toLowerCase()}`;
    return NextResponse.rewrite(url);
  }

  const localized = routeLocale(request);
  if (localized) return localized;

  const path = request.nextUrl.pathname;

  // Marketing + public pages need nothing from Supabase here, skip the
  // client and the getSession round-trip entirely (this runs on EVERY
  // navigation). Everything else is public too: API routes authenticate
  // themselves (401 or Stripe signature), and this gate is a UX layer only.
  if (!needsSession(path)) {
    return NextResponse.next({ request });
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anon) return NextResponse.next({ request });

  let response = NextResponse.next({ request });
  const supabase = createServerClient(url, anon, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });

  // Cookie-only read: no network round-trip (getUser() phones home on every
  // tap). A forged cookie only gets past this UX gate, every page and RLS
  // policy re-verifies with getUser() server-side, which bounces to /login.
  const {
    data: { session },
  } = await supabase.auth.getSession();
  const user = session?.user ?? null;

  if (!user && isGated(path)) {
    return NextResponse.redirect(publicUrl(request, '/login'));
  }
  // Signed out on an invite: remember it until they are in.
  const invite = inviteTokenFromPath(path);
  if (invite && !user && !request.nextUrl.searchParams.has('err')) {
    response.cookies.set(INVITE_COOKIE, invite, { path: '/', maxAge: 7 * 24 * 3600, sameSite: 'lax', httpOnly: true });
  }
  // Signed in, however they got here: finish the invite, once.
  const pending = request.cookies.get(INVITE_COOKIE)?.value;
  if (user && isInviteToken(pending) && (path === '/login' || isGated(path)) && !request.headers.has('next-router-prefetch')) {
    const join = NextResponse.redirect(new URL(`/invite/${pending}`, publicOrigin(request)));
    response.cookies.getAll().forEach((c) => join.cookies.set(c));
    join.cookies.delete(INVITE_COOKIE);
    return join;
  }
  if (user && path === '/login') {
    return NextResponse.redirect(publicUrl(request, '/dashboard'));
  }
  // Home is always Social media. Signing in or opening the app never jumps to
  // the link page; Profile link opens from the rail's grid menu.
  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|avif|ico)$).*)'],
};

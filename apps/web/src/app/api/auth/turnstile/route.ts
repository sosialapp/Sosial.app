import { NextResponse } from 'next/server';
import { CAPTCHA_VERIFY_URL, captchaProvider, captchaSecret, humanCookie } from '@/lib/turnstile';

export const runtime = 'nodejs';

/**
 * Verify a bot-check token (Cloudflare Turnstile or hCaptcha), server-side. On success a short-lived
 * signed cookie lets the Google OAuth callback confirm that this browser
 * solved the check. Without the secret the endpoint is a no-op so a deployment
 * without keys keeps working.
 */
export async function POST(request: Request) {
  const secret = captchaSecret();
  if (!secret) return NextResponse.json({ ok: true, disabled: true });

  const body = (await request.json().catch(() => null)) as { token?: unknown } | null;
  const token = typeof body?.token === 'string' ? body.token : '';
  if (!token || token.length > 4096) return NextResponse.json({ ok: false, error: 'missing' }, { status: 400 });

  const ip =
    request.headers.get('cf-connecting-ip') ??
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    '';
  const form = new URLSearchParams({ secret, response: token });
  if (ip) form.set('remoteip', ip);

  let result: { success?: boolean; action?: string } = {};
  try {
    const res = await fetch(CAPTCHA_VERIFY_URL[captchaProvider()], {
      method: 'POST',
      body: form,
      cache: 'no-store',
    });
    result = await res.json().catch(() => ({}));
  } catch {
    return NextResponse.json({ ok: false, error: 'unreachable' }, { status: 502 });
  }

  if (!result.success || (result.action && result.action !== 'auth')) {
    return NextResponse.json({ ok: false, error: 'invalid' }, { status: 400 });
  }

  const cookie = humanCookie();
  const out = NextResponse.json({ ok: true });
  out.cookies.set(cookie.name, cookie.value, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: cookie.maxAge,
    path: '/',
  });
  return out;
}

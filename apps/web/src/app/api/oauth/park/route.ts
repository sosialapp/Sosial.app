import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { deviceOf } from '@/lib/connectEvents';

export const dynamic = 'force-dynamic';

const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v ? v.slice(0, max) : null);

/**
 * POST /api/oauth/park { nonce, code } | { nonce, error }
 * The login page of the mobile app (/auth.html) leaves the network's answer
 * here before it jumps back to the app. Inside another app's browser
 * (Facebook's, for one) that jump goes nowhere: the page said "Login complete"
 * and the app never heard of it. The phone that started the login holds the
 * nonce and collects the answer with take_oauth_return() (p247).
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { nonce?: unknown; code?: unknown; error?: unknown } | null;
  const nonce = typeof body?.nonce === 'string' ? body.nonce : '';
  const code = typeof body?.code === 'string' && body.code.length <= 2000 ? body.code : null;
  const error = text(body?.error, 300);
  if (!/^[A-Za-z0-9_-]{32,100}$/.test(nonce) || (!code && !error)) {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  const sb = await createClient();
  const { data, error: failed } = await sb.rpc('stash_oauth_return', {
    p_state: nonce,
    p_provider: 'mobile',
    p_code: code,
    p_error: error,
    p_device: deviceOf(req.headers.get('user-agent')),
  });
  return NextResponse.json({ ok: !failed && data === true });
}

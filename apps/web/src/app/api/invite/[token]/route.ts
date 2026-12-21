import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { createClient, WORKSPACE_COOKIE } from '@/lib/supabase/server';
import { publicOrigin } from '@/lib/site';
import { INVITE_COOKIE, inviteErrorCode, isInviteToken, type InviteErrorCode } from '@/lib/invite';

export const runtime = 'nodejs';

/**
 * Invite redeem (the cookie-setting half). Server Components cannot write
 * cookies, so the invite page hands signed-in users here: accept the token,
 * remember the joined workspace, land in the team, never in a stray
 * personal workspace.
 */
export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const origin = publicOrigin(req);
  const fail = (code: InviteErrorCode) => {
    const res = NextResponse.redirect(`${origin}/invite/${token}?err=${code}`);
    res.cookies.delete(INVITE_COOKIE);
    return res;
  };

  if (!isInviteToken(token)) return fail('missing');

  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) {
    return NextResponse.redirect(`${origin}/login?next=${encodeURIComponent(`/invite/${token}`)}`);
  }

  // Safe to repeat: a teammate who clicks the link again just lands in the team.
  // It also points the account at the team, so the phone app opens it too.
  const { data: workspaceId, error } = await sb.rpc('accept_invite', { p_token: token });
  if (error || typeof workspaceId !== 'string') {
    console.warn(`[invite] accept failed: ${error?.message ?? 'no workspace returned'}`);
    return fail(inviteErrorCode(error?.message));
  }

  // new=1: the invite email just created this account, so it has no password.
  const isNew = new URL(req.url).searchParams.get('new') === '1';
  const res = NextResponse.redirect(`${origin}${isNew ? '/auth/reset?joined=1' : '/calendar'}`);
  res.cookies.set(WORKSPACE_COOKIE, workspaceId, {
    path: '/',
    maxAge: 365 * 24 * 3600,
    sameSite: 'lax',
    httpOnly: true,
  });
  res.cookies.delete(INVITE_COOKIE);
  return res;
}

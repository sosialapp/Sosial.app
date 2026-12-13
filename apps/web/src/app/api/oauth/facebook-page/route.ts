import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { createClient } from '@/lib/supabase/server';
import { channelManageError } from '@/lib/channelAccess';
import { PICK_COOKIE, b64d, type PickState } from '@/lib/oauthServer';

const GRAPH = 'https://graph.facebook.com/v23.0';

/**
 * POST /api/oauth/facebook-page { page: "https://facebook.com/p/Name-123…" }
 *
 * The fallback for a Page that Facebook does not return from /me/accounts:
 * a Page inside a Business Portfolio often only appears through a business
 * edge that needs business_management. The OAuth callback keeps the user
 * token for ten minutes, and this route uses it to read the Page directly by
 * its id or username, then imports that Page token.
 */

function pageKey(raw: string): string {
  const s = raw.trim().replace(/^@/, '');
  if (!s) return '';
  if (/^\d{6,}$/.test(s)) return s;
  // Share links carry an opaque token, not a Page id or username.
  if (/facebook\.com\/share\//i.test(s)) return '';
  // A bare word is a Page username, dots allowed (@abvisuals.viral).
  const bare = !/^https?:\/\//i.test(s) && !/[/?#]/.test(s);
  if (bare) return /^(www\.|m\.|web\.)?facebook\.com$/i.test(s) ? '' : s;
  const withScheme = /^https?:\/\//i.test(s) ? s : `https://${s}`;
  const numeric =
    s.match(/[?&]id=(\d{6,})/i)?.[1] ??
    s.match(/-(\d{6,})(?:[/?#]|$)/)?.[1] ??
    s.match(/\/(\d{6,})(?:[/?#]|$)/)?.[1];
  if (numeric) return numeric;
  try {
    const parts = new URL(withScheme).pathname.split('/').filter(Boolean);
    const last = parts[parts.length - 1] ?? '';
    // /p/<name>-<id> is handled above; a plain /PageName is a username.
    if (last && last !== 'p' && last !== 'profile.php' && !/^\d+$/.test(last)) return last;
  } catch { /* not a URL */ }
  return '';
}

async function edgeDetail(err: unknown): Promise<string | null> {
  try {
    const ctx = (err as { context?: unknown }).context;
    const res = ctx as Response | null;
    const body =
      res && typeof res.json === 'function'
        ? await (typeof res.clone === 'function' ? res.clone() : res).json().catch(() => null)
        : (ctx as { error?: unknown } | null);
    const msg = (body as { error?: unknown } | null)?.error;
    return typeof msg === 'string' && msg ? msg : null;
  } catch {
    return null;
  }
}

export async function POST(req: Request) {
  let raw = '';
  try {
    raw = String((await req.json())?.page ?? '');
  } catch {
    return NextResponse.json({ error: 'Body must be JSON.' }, { status: 400 });
  }
  const key = pageKey(raw);
  if (!key) {
    return NextResponse.json(
      { error: 'Paste the full Page link or its numeric Page ID.' },
      { status: 400 },
    );
  }

  const jar = await cookies();
  const pick = b64d<PickState>(jar.get(PICK_COOKIE)?.value);
  if (!pick?.user_token) {
    return NextResponse.json(
      { error: 'That Facebook login expired. Connect Facebook again.' },
      { status: 400 },
    );
  }

  const sb = await createClient();
  const {
    data: { session },
  } = await sb.auth.getSession();
  if (!session) return NextResponse.json({ error: 'Sign in first.' }, { status: 401 });
  const denied = await channelManageError(sb, pick.workspace_id);
  if (denied) return NextResponse.json({ error: denied }, { status: 403 });

  const r = await fetch(
    `${GRAPH}/${encodeURIComponent(key)}?fields=id,name,access_token,picture&access_token=${encodeURIComponent(pick.user_token)}`,
    { cache: 'no-store' },
  );
  const page = (await r.json().catch(() => null)) as
    | {
        id?: unknown;
        name?: unknown;
        access_token?: unknown;
        picture?: { data?: { url?: unknown } };
        error?: { message?: unknown };
      }
    | null;
  if (!r.ok || page?.error) {
    const msg = typeof page?.error?.message === 'string' ? page.error.message : 'Facebook refused that Page.';
    return NextResponse.json({ error: `Could not read that Page. ${msg.slice(0, 160)}` }, { status: 502 });
  }
  const pageId = typeof page?.id === 'string' ? page.id : '';
  const token = typeof page?.access_token === 'string' ? page.access_token : '';
  if (!pageId || !token) {
    return NextResponse.json(
      {
        error:
          'That Page did not issue a content token. Give your Facebook user Create content access to the Page, then connect again.',
      },
      { status: 400 },
    );
  }
  const avatar = typeof page?.picture?.data?.url === 'string' ? page.picture.data.url : '';
  const { error: impErr } = await sb.functions.invoke('import-channel-token', {
    body: {
      workspace_id: pick.workspace_id,
      provider: 'facebook',
      external_id: pageId,
      display_name: typeof page?.name === 'string' ? page.name : 'Facebook Page',
      metadata: { ...(avatar ? { avatar } : {}), ...(pick.meta_user_id ? { meta_user_id: pick.meta_user_id } : {}) },
      access_token: token,
    },
  });
  if (impErr) {
    return NextResponse.json(
      { error: (await edgeDetail(impErr)) ?? impErr.message },
      { status: 502 },
    );
  }
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(PICK_COOKIE);
  return res;
}

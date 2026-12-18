import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { publicOrigin } from '@/lib/site';
import { importHostedConnectAccount } from '@/lib/apiConnectFinish';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface SessionRow {
  id: string;
  workspace_id: string;
  profile_id: string;
  api_key_id: string | null;
  provider: string;
  redirect_url: string | null;
  status: string;
  expires_at: string;
  oauth_app_id: string | null;
  pending_pages_secret_id: string | null;
}

interface PickedPage {
  id: string;
  name: string;
  access_token?: string;
  picture?: string;
  missing?: boolean;
  viaBusiness?: boolean;
}

interface PickedPagesPayload {
  pages?: PickedPage[];
  meta_user_id?: string;
  user_token?: string;
}

const GRAPH = 'https://graph.facebook.com/v23.0';

/** Extract a Facebook Page id or username from a pasted Page URL or id. */
function pageKey(raw: string): string {
  const s = raw.trim().replace(/^@/, '');
  if (!s) return '';
  if (/^\d{6,}$/.test(s)) return s;
  if (/facebook\.com\/share\//i.test(s)) return '';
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
    if (last && last !== 'p' && last !== 'profile.php' && !/^\d+$/.test(last)) return last;
  } catch { /* not a URL */ }
  return '';
}

async function readManualPage(raw: string, userToken: string | undefined): Promise<{ page?: PickedPage; error?: string }> {
  if (!userToken) return { error: 'That Facebook login expired. Connect Facebook again.' };
  const key = pageKey(raw);
  if (!key) return { error: 'Paste the full Page link or its numeric Page ID.' };
  const r = await fetch(
    `${GRAPH}/${encodeURIComponent(key)}?fields=id,name,access_token,picture&access_token=${encodeURIComponent(userToken)}`,
    { cache: 'no-store' },
  );
  const j = (await r.json().catch(() => null)) as
    | { id?: string; name?: string; access_token?: string; picture?: { data?: { url?: string } }; error?: { message?: string } }
    | null;
  if (!r.ok || j?.error) {
    return { error: `Could not read that Page. ${String(j?.error?.message || 'Facebook refused that Page.').slice(0, 160)}` };
  }
  if (!j?.id || !j?.access_token) {
    return { error: 'That Page did not issue a content token. Give your Facebook user Create content access to the Page, then connect again.' };
  }
  return {
    page: {
      id: j.id,
      name: j.name || 'Facebook Page',
      access_token: j.access_token,
      picture: j.picture?.data?.url,
    },
  };
}

function finish(
  origin: string,
  s: SessionRow,
  ok: boolean,
  extra: Record<string, string>,
  error?: string,
): Response {
  const base = s.redirect_url || `${origin}/connect/${s.id}`;
  let u: URL;
  try {
    u = new URL(base, origin);
  } catch {
    u = new URL(`${origin}/connect/${s.id}`);
  }
  if (ok) {
    u.searchParams.set('connected', s.provider);
    for (const [k, v] of Object.entries(extra)) u.searchParams.set(k, v);
  } else {
    u.searchParams.set('error', error || 'Connect failed.');
    u.searchParams.set('session_id', s.id);
  }
  return NextResponse.redirect(u, { status: 303 });
}

/**
 * POST /api/connect/[id]/finish
 * Second half of the hosted Facebook connect: the customer picked a Page
 * from the list parked in Vault by the OAuth callback.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const origin = publicOrigin(req);
  const admin = supabaseAdmin();
  const back = (msg: string): Response => {
    const u = new URL(`/connect/${id}`, origin);
    u.searchParams.set('error', msg);
    return NextResponse.redirect(u, { status: 303 });
  };

  if (!/^[0-9a-f-]{36}$/i.test(id)) return back('Connect session not found.');

  const { data } = await admin.from('api_connect_sessions').select('*').eq('id', id).maybeSingle();
  const s = data as SessionRow | null;
  if (!s || s.provider !== 'facebook') return back('Connect session not found.');
  if (s.status !== 'pending') return finish(origin, s, false, {}, 'This connect session is already complete.');
  if (Date.parse(s.expires_at) < Date.now()) {
    await admin.from('api_connect_sessions').update({ status: 'expired' }).eq('id', s.id);
    return back('This connect link expired. Create a new one.');
  }
  if (!s.pending_pages_secret_id) return back('The Facebook Page list expired. Create a new connect session.');

  let pageId = '';
  let pageLink = '';
  try {
    const ct = req.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      const b = (await req.json()) as { page_id?: unknown; page_url?: unknown; page_link?: unknown; page?: unknown };
      pageId = String(b.page_id ?? '');
      pageLink = String(b.page_url ?? b.page_link ?? b.page ?? '');
    } else {
      const fd = await req.formData();
      pageId = String(fd.get('page_id') ?? '');
      pageLink = String(fd.get('page_link') ?? fd.get('page_url') ?? '');
    }
  } catch {
    return back('Body must be form data or JSON.');
  }
  if (!pageId && !pageLink.trim()) return back('Pick a Page first.');

  const { data: rawSecret, error: secretErr } = await admin.rpc('vault_read_secret', {
    secret_id: s.pending_pages_secret_id,
  });
  if (secretErr || typeof rawSecret !== 'string' || !rawSecret) {
    await admin
      .from('api_connect_sessions')
      .update({ status: 'error', error: 'The Facebook Page list expired. Create a new connect session.', consumed_at: new Date().toISOString() })
      .eq('id', s.id);
    return finish(origin, s, false, {}, 'The Facebook Page list expired. Create a new connect session.');
  }
  let parked: PickedPagesPayload;
  try {
    parked = JSON.parse(rawSecret) as PickedPagesPayload;
  } catch {
    return back('Could not read the Facebook Page list. Create a new connect session.');
  }
  let page = pageId && Array.isArray(parked.pages) ? parked.pages.find((p) => p.id === pageId) : null;
  if (!page && pageLink.trim()) {
    const manual = await readManualPage(pageLink, parked.user_token);
    if (manual.error) return back(manual.error);
    page = manual.page ?? null;
  }
  if (!page) return back('Pick a Facebook Page from the list.');
  if (!page.access_token) {
    return back(
      'That Page has no content role, so it cannot publish. Ask a Page admin for a Create content role, then connect again.',
    );
  }

  // Claim the session before charging or importing so a double submit cannot
  // connect or bill the same session twice. Clearing the secret also deletes
  // the temporary Page tokens from Vault.
  const { data: claimed } = await admin
    .from('api_connect_sessions')
    .update({ pending_pages_secret_id: null })
    .eq('id', s.id)
    .eq('status', 'pending')
    .eq('pending_pages_secret_id', s.pending_pages_secret_id)
    .select('id')
    .maybeSingle();
  if (!claimed) return back('This connect session is already complete.');

  const result = await importHostedConnectAccount(admin, s, {
    provider: 'facebook',
    external_id: page.id,
    display_name: page.name,
    metadata: {
      ...(page.picture ? { avatar: page.picture } : {}),
      ...(parked.meta_user_id ? { meta_user_id: parked.meta_user_id } : {}),
    },
    access_token: page.access_token,
  });
  if (!result.ok) {
    await admin
      .from('api_connect_sessions')
      .update({ status: 'error', error: result.error.slice(0, 300), consumed_at: new Date().toISOString() })
      .eq('id', s.id);
    return finish(origin, s, false, {}, result.error);
  }

  await admin
    .from('api_connect_sessions')
    .update({
      status: 'connected',
      channel_id: result.channelId,
      error: null,
      consumed_at: new Date().toISOString(),
      code_verifier: null,
    })
    .eq('id', s.id);

  return finish(origin, s, true, {
    profile_id: s.profile_id,
    ...(result.channelId ? { channel_id: result.channelId } : {}),
    session_id: s.id,
  });
}

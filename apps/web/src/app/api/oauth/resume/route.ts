import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { createClient } from '@/lib/supabase/server';
import { isOAuthProvider } from '@/lib/oauth';
import { FLOW_COOKIE, PICK_COOKIE, b64d, cookieOpts, type FlowState } from '@/lib/oauthServer';
import { finishConnect } from '@/lib/oauthFinish';
import { publicOrigin } from '@/lib/site';

export const dynamic = 'force-dynamic';

/**
 * POST /api/oauth/resume
 * The Channels page calls this whenever it comes back into view. When this
 * browser has a connect in flight (its flow cookie) and the network's answer
 * landed in another browser (the phone's TikTok or Instagram app, p247), it
 * collects that answer and finishes the connect here, as the callback would.
 *
 * Answers `{ pending: true }` while a connect is still out, `{ url }` once it
 * finished (the page navigates there for the usual banner), and `{}` when
 * there is nothing in flight.
 */
export async function POST(req: Request) {
  const jar = await cookies();
  const flow = b64d<FlowState>(jar.get(FLOW_COOKIE)?.value);
  if (!flow || !isOAuthProvider(flow.provider) || !flow.workspace_id || !flow.nonce) {
    return NextResponse.json({});
  }
  const sb = await createClient();
  const { data, error } = await sb.rpc('take_oauth_return', { p_state: flow.nonce });
  const row = (Array.isArray(data) ? data[0] : data) as { code?: string | null; error?: string | null } | null;
  if (error || !row) return NextResponse.json({ pending: true });

  const params = new URLSearchParams();
  if (row.code) params.set('code', row.code);
  if (row.error) {
    const [err, ...desc] = row.error.split(': ');
    params.set('error', err);
    if (desc.length) params.set('error_description', desc.join(': '));
  }
  const origin = publicOrigin(req);
  return finishConnect(flow, params, origin, (qs, pick) => {
    const res = NextResponse.json({ url: `/channels${qs}` });
    res.cookies.delete(FLOW_COOKIE);
    if (pick) res.cookies.set(PICK_COOKIE, pick, cookieOpts(origin));
    return res;
  });
}

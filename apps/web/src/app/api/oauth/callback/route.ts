import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { createClient } from '@/lib/supabase/server';
import { isOAuthProvider } from '@/lib/oauth';
import { FLOW_COOKIE, PICK_COOKIE, b64d, cookieOpts, type FlowState } from '@/lib/oauthServer';
import { publicOrigin } from '@/lib/site';
import { deviceOf, logConnect, type ConnectKind } from '@/lib/connectEvents';
import { edgeDetail, finishConnect } from '@/lib/oauthFinish';

/**
 * GET /api/oauth/callback?code=…&state=…
 * Provider landing: verify the flow cookie, exchange the code server-side,
 * import the channel, and bounce back to /channels with the result.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const origin = publicOrigin(req);
  const incomingState = url.searchParams.get('state');

  // Media-source picker landing (state `cloud:<provider>:<nonce>` from the
  // composer's add-media dialog) and the Notion content-source connect popup.
  // Nothing is imported or persisted here, the code is posted to the opener,
  // which swaps it through the matching route. The opener matches on nonce.
  if (incomingState?.startsWith('cloud:')) {
    return cloudPickerResult(url, origin);
  }
  const jar = await cookies();
  const flow = b64d<FlowState>(jar.get(FLOW_COOKIE)?.value);
  /**
   * Consent opened in its own tab (FlowState.popup): there is no page to land
   * on, so post the result to the opener and close. BroadcastChannel goes
   * first, the provider's COOP headers can null window.opener on the way back;
   * the opener postMessage stays as the older-browser fallback. Same-tab links
   * keep the plain redirect. `pick` rides on this same response so the opener's
   * next render (the Page / location picker) still finds it in the cookie jar.
   */
  const popup = flow?.popup === true;
  const done = (qs: string, pick?: string) => {
    // Absolute path, not a bare query: the opener navigates on this and the
    // fallback link below is resolved against the callback URL itself.
    const dest = `/channels${qs}`;
    if (popup) {
      const safe = JSON.stringify({
        type: 'sosial-oauth',
        workspace_id: flow?.workspace_id ?? '',
        url: dest,
      }).replace(/</g, '\\u003c');
      const res = new NextResponse(
        `<!doctype html><html><body style="font-family:system-ui,sans-serif;padding:28px">` +
          `<script>` +
          `try{var bc=new BroadcastChannel("sosial-oauth");bc.postMessage(${safe});bc.close();}catch(e){}` +
          `try{window.opener&&window.opener.postMessage(${safe},"${origin}");}catch(e){}` +
          `setTimeout(function(){window.close();},300);` +
          `</script>` +
          `<p>Done, you can close this tab.</p>` +
          `<p><a href="${dest}">Continue in Sosial</a></p>` +
          `</body></html>`,
        {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
        },
      );
      res.cookies.delete(FLOW_COOKIE);
      if (pick) res.cookies.set(PICK_COOKIE, pick, cookieOpts(origin));
      return res;
    }
    const res = NextResponse.redirect(`${origin}${dest}`);
    res.cookies.delete(FLOW_COOKIE);
    if (pick) res.cookies.set(PICK_COOKIE, pick, cookieOpts(origin));
    return res;
  };

  // Connect funnel (p244). Success and the errors raised inside the
  // oauth-exchange / import-channel-token functions are logged there; this
  // route logs only what happens outside them.
  const log = async (kind: ConnectKind, detail?: string | null) =>
    logConnect(await createClient(), flow?.provider, kind, { detail, workspaceId: flow?.workspace_id });

  const state = url.searchParams.get('state');
  // No flow cookie and no Sosial login: this is not the browser that started
  // the connect (a phone handed the consent page to the network's app or
  // in-app browser). Park the answer for the starting browser to collect
  // (p247). Signed in here means the flow simply expired: the error below.
  if (!flow && state && (url.searchParams.get('code') || url.searchParams.get('error'))) {
    const { data: { session } } = await (await createClient()).auth.getSession();
    if (!session) return handoffPage(url, req);
  }
  if (!flow || !isOAuthProvider(flow.provider) || !flow.workspace_id || !flow.nonce || flow.nonce !== state) {
    await log('error', flow ? 'login expired (state mismatch)' : 'login expired (no flow cookie)');
    return done(`?error=${encodeURIComponent('That login expired, try connecting again.')}`);
  }
  return finishConnect(flow, url.searchParams, origin, done);
}

/**
 * Media-source picker landing (state `cloud:<provider>:<nonce>` from the
 * composer's "add media" dialog). Swaps the code for tokens via
 * cloud-exchange, nothing is imported or stored, and hands the result to
 * the opener window, which keeps tokens in sessionStorage (device-only).
 */async function cloudPickerResult(url: URL, origin: string) {
  const page = (payload: Record<string, unknown>) => {
    const safe = JSON.stringify(payload).replace(/</g, '\\u003c');
    return new Response(
      `<!doctype html><html><body><script>` +
        // BroadcastChannel first: survives severed window.opener (provider
        // COOP headers can null it on the way back). Opener postMessage kept
        // as the fallback for older browsers.
        `try{var bc=new BroadcastChannel("sosial-cloud");bc.postMessage(${safe});bc.close();}catch(e){}` +
        `try{window.opener&&window.opener.postMessage(${safe},"${origin}");}catch(e){}` +
        `setTimeout(function(){window.close();},400);` +
        `document.body.innerHTML="<p style='font-family:sans-serif'>Done, you can close this tab.</p>";` +
        `</script></body></html>`,
      { headers: { 'Content-Type': 'text/html' } },
    );
  };
  const fail = (msg: string, nonce: string) =>
    page({ type: 'sosial-cloud', nonce, ok: false, error: msg });

  const [, provider, nonce] = (url.searchParams.get('state') ?? '').split(':');
  if ((provider !== 'dropbox' && provider !== 'google' && provider !== 'canva' && provider !== 'notion' && provider !== 'onedrive') || !nonce) {
    return fail('That login expired, try connecting again.', '');
  }
  const providerErr = url.searchParams.get('error');
  const code = url.searchParams.get('code');
  if (providerErr || !code) {
    return fail(
      url.searchParams.get('error_description') || 'The provider refused the login.',
      nonce,
    );
  }
  // Canva uses PKCE: the verifier lives in the opener's memory and must
  // never travel in a URL, so hand the code back and let the dialog finish
  // the exchange itself via cloud-exchange. Notion connect posts the code to
  // /api/notion (which exchanges it server-side through notion-connect).
  // OneDrive hands the code back the same way (client secret stays in the
  // edge fn; the dialog exchanges via cloud-exchange itself).
  if (provider === 'canva' || provider === 'notion' || provider === 'onedrive') {
    return page({ type: 'sosial-cloud', nonce, ok: true, code });
  }
  const sb = await createClient();
  const {
    data: { session },
  } = await sb.auth.getSession();
  if (!session) return fail('Sign in first.', nonce);
  const { data, error: fnErr } = await sb.functions.invoke('cloud-exchange', {
    body: { provider, code, redirect_uri: `${origin}/auth.html` },
  });
  const tokens = (data ?? {}) as { access_token?: string; refresh_token?: string; expires_in?: number };
  const errMsg =
    (data as { error?: string } | null)?.error ?? (await edgeDetail(fnErr)) ?? fnErr?.message;
  if (errMsg || !tokens.access_token) {
    return fail(errMsg || 'The provider hid the login, try again.', nonce);
  }
  return page({
    type: 'sosial-cloud',
    nonce,
    ok: true,
    access_token: tokens.access_token,
    refresh_token: tokens.refresh_token ?? null,
    expires_in: tokens.expires_in ?? 14400,
  });
}

/**
 * The consent answer came back in a browser that did not start the connect
 * (no flow cookie): typically a phone where the network opened its own app
 * or in-app browser, which has no Sosial login. Park the answer under its
 * state for the starting browser to collect (/api/oauth/resume, p247) and
 * tell the user to switch back. Nothing is exchanged or saved here.
 */
async function handoffPage(url: URL, req: Request): Promise<Response> {
  const state = url.searchParams.get('state') ?? '';
  const code = url.searchParams.get('code');
  const error = url.searchParams.get('error');
  let parked = false;
  try {
    const sb = await createClient();
    const { data } = await sb.rpc('stash_oauth_return', {
      p_state: state,
      p_provider: null,
      p_code: code,
      p_error: error ? [error, url.searchParams.get('error_description')].filter(Boolean).join(': ') : null,
      p_device: deviceOf(req.headers.get('user-agent')),
    });
    parked = data === true;
  } catch {
    parked = false;
  }
  const title = parked ? 'Almost done' : 'This link was already used';
  const body = parked
    ? 'Go back to the browser where Sosial is open. Your channel finishes connecting there by itself.'
    : 'Go back to Sosial and try connecting again.';
  return new NextResponse(
    '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sosial</title></head>' +
      '<body style="font-family:system-ui,sans-serif;padding:32px 24px;max-width:460px;margin:0 auto;color:#0b1220">' +
      `<h1 style="font-size:24px;margin:0 0 10px">${title}</h1>` +
      `<p style="font-size:16px;line-height:1.5;margin:0">${body}</p>` +
      '</body></html>',
    { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
  );
}

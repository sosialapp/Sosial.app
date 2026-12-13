import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { createClient } from '@/lib/supabase/server';
import { channelManageError } from '@/lib/channelAccess';
import { isOAuthProvider, redirectUri } from '@/lib/oauth';
import {
  FLOW_COOKIE,
  PICK_COOKIE,
  b64d,
  b64e,
  cookieOpts,
  type FlowState,
  type PickState,
} from '@/lib/oauthServer';
import { publicOrigin } from '@/lib/site';
import { isCancel, logConnect, type ConnectKind } from '@/lib/connectEvents';

interface ExchangePayload {
  error?: string;
  access_token?: string;
  refresh_token?: string;
  expires_at?: string;
  /** When the renewal ends (LinkedIn, TikTok, Pinterest report it): reconnect-by date. */
  refresh_expires_at?: string;
  external_id?: string;
  display_name?: string;
  handle?: string;
  instance_url?: string;
  metadata?: Record<string, string>;
  pages?: PickState['pages'];
  meta_user_id?: string;
  user_token?: string;
}

/**
 * supabase-js throws FunctionsHttpError("Edge Function returned a non-2xx
 * status code") with the server's JSON body on `context`, dig out our
 * `error` message so the user sees the real reason, not the generic text.
 */
async function edgeDetail(err: unknown): Promise<string | null> {
  try {
    const ctx = (err as { context?: unknown }).context;
    const res = ctx as Response | null;
    const body =
      res && typeof res.json === 'function'
        ? await (typeof res.clone === 'function' ? res.clone() : res)
            .json()
            .catch(() => null)
        : (ctx as { error?: unknown } | null);
    const msg = (body as { error?: unknown } | null)?.error;
    return typeof msg === 'string' && msg ? msg : null;
  } catch {
    return null;
  }
}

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
  if (!flow || !isOAuthProvider(flow.provider) || !flow.workspace_id || !flow.nonce || flow.nonce !== state) {
    await log('error', flow ? 'login expired (state mismatch)' : 'login expired (no flow cookie)');
    return done(`?error=${encodeURIComponent('That login expired, try connecting again.')}`);
  }
  const providerErr = url.searchParams.get('error');
  const code = url.searchParams.get('code');
  if (providerErr || !code) {
    const desc = url.searchParams.get('error_description');
    const cancelled = isCancel(providerErr, url.searchParams.get('error_reason'));
    await log(cancelled ? 'cancel' : 'error', [providerErr, desc].filter(Boolean).join(': ') || 'no code returned');
    return done(`?error=${encodeURIComponent(desc || 'The provider refused the login.')}`);
  }

  const sb = await createClient();
  const {
    data: { session },
  } = await sb.auth.getSession();
  if (!session) return done(`?error=${encodeURIComponent('Sign in first.')}`);
  const denied = await channelManageError(sb, flow.workspace_id);
  if (denied) {
    await log('blocked', denied);
    return done(`?error=${encodeURIComponent(denied)}`);
  }

  const { data, error: fnErr } = await sb.functions.invoke('oauth-exchange', {
    body: {
      provider: flow.provider,
      code,
      verifier: flow.verifier,
      redirect_uri: redirectUri(origin),
      instance: flow.instance,
      client_id: flow.clientId,
      client_secret: flow.clientSecret,
    },
  });
  const payload = (data ?? {}) as ExchangePayload;
  const fail = payload.error ?? (await edgeDetail(fnErr)) ?? fnErr?.message;
  if (fail) {
    // oauth-exchange logs its own refusals; a call that never got an answer
    // from it (no payload.error) is logged here.
    if (!payload.error) await log('error', `oauth-exchange: ${fail}`);
    return done(`?error=${encodeURIComponent(fail)}`);
  }

  // Meta tokens are per-Page, stash the list and let the user pick one.
  if (flow.provider === 'facebook') {
    await log('pick', payload.pages?.length ? `${payload.pages.length} pages` : 'no pages listed');
    if (!payload.pages?.length) {
      // A Page owned through a Business Portfolio does not appear in
      // /me/accounts without business_management. Keep the user token for ten
      // minutes so the Channels page can fetch that Page by its direct id.
      const pick: PickState = {
        workspace_id: flow.workspace_id,
        nonce: flow.nonce,
        pages: [],
        ...(payload.user_token ? { user_token: payload.user_token } : {}),
        ...(payload.meta_user_id ? { meta_user_id: payload.meta_user_id } : {}),
      };
      return done('?connect=facebook&manual=1', fitPick(pick));
    }
    const pick: PickState = {
      workspace_id: flow.workspace_id,
      nonce: flow.nonce,
      pages: payload.pages,
      ...(payload.user_token ? { user_token: payload.user_token } : {}),
      ...(payload.meta_user_id ? { meta_user_id: payload.meta_user_id } : {}),
    };
    return done('?connect=facebook', fitPick(pick));
  }

  // GBP posts per-location, stash tokens + locations, the panel picks one.
  if (flow.provider === 'gmb') {
    const gg = payload as ExchangePayload & { locations?: { name: string; title: string }[] };
    if (!payload.access_token || !Array.isArray(gg.locations)) {
      await log('error', 'Google returned no token or locations');
      return done(`?error=${encodeURIComponent('Google hid the login, try connecting again.')}`);
    }
    await log('pick', `${gg.locations.length} locations`);
    const pick: PickState = {
      workspace_id: flow.workspace_id,
      nonce: flow.nonce,
      pages: [],
      gmb: {
        access_token: payload.access_token,
        refresh_token: payload.refresh_token,
        expires_at: payload.expires_at,
        locations: gg.locations,
      },
    };
    return done('?connect=gmb', b64e(pick));
  }

  if (!payload.access_token || !payload.external_id) {
    await log('error', 'exchange returned no token or account id');
    return done(`?error=${encodeURIComponent('The provider hid the account, try again.')}`);
  }

  // Ghost sweep (instagram/threads only): a past id-less exchange may have
  // left a username-keyed row for this same @handle. Usernames are globally
  // unique on those networks, so same display_name + different key ⇒ stale
  // ghost. Best-effort, never breaks the connect.
  if (
    (flow.provider === 'instagram' || flow.provider === 'threads') &&
    payload.display_name &&
    payload.external_id
  ) {
    try {
      const { data: siblings } = await sb
        .from('connected_channels')
        .select('external_id')
        .eq('workspace_id', flow.workspace_id)
        .eq('provider', flow.provider)
        .eq('display_name', payload.display_name)
        .neq('external_id', payload.external_id);
      for (const sib of (siblings ?? []) as { external_id: string }[]) {
        if (!sib.external_id) continue;
        await sb.functions.invoke('remove-channel-token', {
          body: { workspace_id: flow.workspace_id, provider: flow.provider, external_id: sib.external_id },
        });
      }
    } catch {
      /* sweep is hygiene, not the connect itself */
    }
  }

  // A reconnect always stores the fresh token: it is how a channel that looks
  // connected but fails (a token Meta or LinkedIn stopped honouring) gets
  // repaired. The channel's own settings survive the swap (import-channel-token
  // keeps its metadata).
  const { error: impErr } = await sb.functions.invoke('import-channel-token', {
    body: {
      workspace_id: flow.workspace_id,
      provider: flow.provider,
      external_id: payload.external_id,
      display_name: payload.display_name,
      handle: payload.handle,
      instance_url: payload.instance_url,
      metadata: payload.metadata ?? {},
      access_token: payload.access_token,
      refresh_token: payload.refresh_token,
      expires_at: payload.expires_at,
      refresh_expires_at: payload.refresh_expires_at,
    },
  });
  if (impErr) {
    // import-channel-token logs its own refusals (they carry a detail).
    const detail = await edgeDetail(impErr);
    if (!detail) await log('error', `import-channel-token: ${impErr.message}`);
    return done(`?error=${encodeURIComponent(detail ?? impErr.message)}`);
  }
  return done(`?connected=${flow.provider}`);
}

/**
 * Browsers drop a Set-Cookie over ~4KB without a word, which reads back as
 * "that login expired" right after a successful Facebook round-trip. Page
 * tokens are the payload, pictures and IG handles are decoration, so shed the
 * decoration first, then the tail of the list, and report how many went.
 */
const MAX_PICK_COOKIE = 3800;

function fitPick(pick: PickState): string {
  const size = (value: string) => Buffer.byteLength(value, 'utf8');
  let pages = pick.pages.map((p) => ({ ...p }));
  const encode = (omitted: number) => b64e({ ...pick, pages, omitted });

  if (size(encode(0)) <= MAX_PICK_COOKIE) return encode(0);

  pages = pages.map((p) => ({
    id: p.id,
    name: p.name,
    access_token: p.access_token,
    missing: p.missing,
    viaBusiness: p.viaBusiness,
  }));
  if (size(encode(0)) <= MAX_PICK_COOKIE) return encode(0);

  let omitted = 0;
  while (pages.length > 1 && size(encode(omitted)) > MAX_PICK_COOKIE) {
    pages = pages.slice(0, -1);
    omitted += 1;
  }
  return encode(omitted);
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

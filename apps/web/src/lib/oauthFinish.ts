import { createClient } from '@/lib/supabase/server';
import { channelManageError } from '@/lib/channelAccess';
import { redirectUriFor } from '@/lib/oauth';
import { b64e, type FlowState, type PickState } from '@/lib/oauthServer';
import { isCancel, logConnect, type ConnectKind } from '@/lib/connectEvents';

/**
 * The second half of a channel connect: swap the network's code for a token
 * and save the channel. Used by the OAuth landing (/api/oauth/callback) and
 * by /api/oauth/resume, which finishes an answer that came back in another
 * browser (p247).
 */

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
  metadata?: Record<string, unknown>;
  scopes?: string[];
  pages?: PickState['pages'];
  meta_user_id?: string;
  user_token?: string;
}

/**
 * supabase-js throws FunctionsHttpError("Edge Function returned a non-2xx
 * status code") with the server's JSON body on `context`, dig out our
 * `error` message so the user sees the real reason, not the generic text.
 */
export async function edgeDetail(err: unknown): Promise<string | null> {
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

/** Where finishConnect sends the user: `qs` goes after /channels; `pick` is the picker cookie. */
export type ConnectDone = (qs: string, pick?: string) => Response;

/**
 * Exchange the network's answer and save the channel. Shared by the OAuth
 * landing (/api/oauth/callback) and /api/oauth/resume, which finishes an answer that landed in another
 * browser. `flow` is already checked against the returned state.
 */
export async function finishConnect(
  flow: FlowState,
  params: URLSearchParams,
  origin: string,
  done: ConnectDone,
): Promise<Response> {
  const log = async (kind: ConnectKind, detail?: string | null) =>
    logConnect(await createClient(), flow.provider, kind, { detail, workspaceId: flow.workspace_id });
  const providerErr = params.get('error');
  const code = params.get('code');
  if (providerErr || !code) {
    const desc = params.get('error_description');
    const cancelled = isCancel(providerErr, params.get('error_reason'));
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

  // Second step of a TikTok connect: keep this regular TikTok login with the
  // TikTok (Business) channel for photo posts (p310), no channel of its own.
  if (flow.photoFor) {
    const { data: pd, error: pErr } = await sb.functions.invoke('tiktok-photo-login', {
      body: {
        workspace_id: flow.workspace_id,
        channel_id: flow.photoFor,
        code,
        redirect_uri: flow.redirectUri || redirectUriFor('tiktok', origin),
      },
    });
    const why = (pd as { error?: string } | null)?.error ?? (pErr ? (await edgeDetail(pErr)) ?? pErr.message : null);
    if (why) return done(`?error=${encodeURIComponent(`TikTok is connected, but photo posts need one more step: ${why}`)}`);
    return done('?connected=tiktok_business');
  }

  const { data, error: fnErr } = await sb.functions.invoke('oauth-exchange', {
    body: {
      provider: flow.provider,
      code,
      verifier: flow.verifier,
      redirect_uri: flow.redirectUri || redirectUriFor(flow.provider, origin),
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
  const { data: imported, error: impErr } = await sb.functions.invoke('import-channel-token', {
    body: {
      workspace_id: flow.workspace_id,
      provider: flow.provider,
      external_id: payload.external_id,
      display_name: payload.display_name,
      handle: payload.handle,
      instance_url: payload.instance_url,
      metadata: payload.metadata ?? {},
      ...(Array.isArray(payload.scopes) && payload.scopes.length ? { scopes: payload.scopes } : {}),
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
  // TikTok connects through TikTok Business, whose API refuses photo posts:
  // go straight on to the same account's regular TikTok login (one more
  // approval), kept with the channel for photos. Self-hosted instances without
  // a regular TikTok app (TT_CLIENT_KEY) skip it: videos still post.
  const newId = (imported as { channel_id?: string } | null)?.channel_id;
  const { data: cfg } = flow.provider === 'tiktok_business' && newId
    ? await sb.functions.invoke('oauth-config', { method: 'GET' })
    : { data: null };
  const ttKey = (cfg as { tiktok?: { client_key?: string } } | null)?.tiktok?.client_key;
  if (flow.provider === 'tiktok_business' && newId && ttKey) {
    const next = new URL('/api/oauth/start', origin);
    next.searchParams.set('provider', 'tiktok');
    next.searchParams.set('workspace_id', flow.workspace_id);
    next.searchParams.set('photo_for', newId);
    if (flow.popup) next.searchParams.set('popup', '1');
    return Response.redirect(next.toString(), 302);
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


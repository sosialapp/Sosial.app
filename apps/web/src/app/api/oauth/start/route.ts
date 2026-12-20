import { NextResponse } from 'next/server';
import { randomBytes, createHash } from 'node:crypto';
import { createClient } from '@/lib/supabase/server';
import { authorizeUrl, isOAuthProvider, redirectFor, type OAuthConfig } from '@/lib/oauth';
import { FLOW_COOKIE, b64e, cookieOpts, type FlowState } from '@/lib/oauthServer';
import { channelManageError } from '@/lib/channelAccess';
import { getEntitlement } from '@/lib/billing/entitlement';
import { getEffectiveLimits } from '@/lib/billing/effective';
import { canConnectProvider } from '@/lib/billing/plans';
import { publicOrigin } from '@/lib/site';
import { deviceOf, logConnect } from '@/lib/connectEvents';

/** X's verifier alphabet (43–128 chars), plain base64url can contain `_`,
 *  which X rejects, so draw from the allowed set like the mobile app. */
const VERIFIER_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';

function newVerifier(): string {
  const rand = randomBytes(64);
  let out = '';
  for (const byte of rand) out += VERIFIER_ALPHABET[byte % VERIFIER_ALPHABET.length];
  return out;
}

/**
 * GET /api/oauth/start?provider=tiktok&workspace_id=…
 * Verifies the session + membership, stashes the flow in an httpOnly cookie,
 * and redirects to the provider's consent page.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const origin = publicOrigin(req);
  const back = (msg: string) =>
    NextResponse.redirect(`${origin}/channels?error=${encodeURIComponent(msg)}`);

  const provider = url.searchParams.get('provider');
  const workspaceId = url.searchParams.get('workspace_id');
  if (!isOAuthProvider(provider)) return back('Unknown provider.');
  if (!workspaceId) return back('Pick a workspace first.');

  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) return back('Sign in first.');
  // From here the user is known: every refusal is logged as 'blocked' so the
  // funnel report shows what stopped them before they reached the network.
  const refuse = async (msg: string) => {
    await logConnect(sb, provider, 'blocked', { detail: msg, workspaceId });
    return back(msg);
  };
  const denied = await channelManageError(sb, workspaceId);
  if (denied) return refuse(denied);

  // Second step of a TikTok connect: the same account's regular TikTok login,
  // kept with the TikTok (Business) channel for photo posts. Not a channel of
  // its own, so plan and channel caps don't apply.
  const photoForRaw = provider === 'tiktok' ? url.searchParams.get('photo_for') : null;
  const photoFor = photoForRaw && /^[0-9a-f-]{36}$/i.test(photoForRaw) ? photoForRaw : null;
  if (!photoFor) {

  // Channel cap, enforced server-side for every plan (never trust the UI).
  // Reconnecting an already-connected provider is always allowed.
  const entitlement = await getEntitlement(workspaceId);
  const effective = await getEffectiveLimits(workspaceId, entitlement.plan);
  const cap = effective.limits.channels;
  // Which account comes back isn't known until the provider answers, so a
  // connected account of this provider lets the sign-in start even at the
  // cap (it may be that account signing in again). import-channel-token
  // makes the exact per-account check afterwards.
  const existing = await sb
    .from('connected_channels')
    .select('id, status')
    .eq('workspace_id', workspaceId)
    .eq('provider', provider)
    .neq('status', 'revoked');
  const rows = (existing.data ?? []) as { id: string; status: string }[];
  // X's paywall: any account of it already here (expired too) may sign in again.
  const canReconnect = rows.length > 0;
  const liveHere = rows.some((r) => r.status === 'connected' || r.status === 'inactive');
  // Paywalled providers (X): free plans can't start NEW connects, but
  // reconnecting an existing account always works.
  if (!canConnectProvider(entitlement.plan, provider) && !canReconnect) {
    return refuse(
      provider === 'tiktok_business'
        ? 'TikTok Business is available on the Ultimate plan only. Upgrade in Billing to connect it.'
        : 'X needs a paid plan, its posting API is paywalled. Upgrade in Billing to connect it.',
    );
  }
  if (cap !== null) {
    // Count every stored account across every team the user OWNS: the total
    // cap is a shared pool (mirrors the p84/p266 trigger). The beta free
    // channel-switch pool is 5 stored with 3 active, so the RPC is the source
    // for both numbers. Revoked rows are history (p102) and expired ones
    // can't post (p226), so neither holds a slot.
    const { data: poolData } = await sb.rpc('channel_pool', {
      p_workspace_id: workspaceId,
    });
    const pool = (poolData ?? null) as { cap?: unknown; used?: unknown } | null;
    const totalCap =
      pool && (typeof pool.cap === 'number' || pool.cap === null)
        ? (pool.cap as number | null)
        : cap;
    let poolCount = pool && typeof pool.used === 'number' ? pool.used : null;
    if (poolCount === null) {
      const owner = (await sb.auth.getUser()).data.user;
      poolCount = 0;
      if (owner) {
        const { data: owned } = await sb
          .from('workspaces')
          .select('id')
          .eq('owner_id', owner.id);
        const ownedIds = (owned ?? []).map((w) => w.id);
        if (ownedIds.length) {
          const { count } = await sb
            .from('connected_channels')
            .select('id', { count: 'exact', head: true })
            .in('workspace_id', ownedIds)
            .in('status', ['connected', 'inactive']);
          poolCount = count ?? 0;
        }
      }
    }
    if (totalCap !== null && poolCount >= totalCap && !liveHere) {
      return refuse(
        `Your plan connects up to ${totalCap} channels across your teams, you're at the cap. Disconnect one or upgrade in Billing.`,
      );
    }
  }

  }

  const flow: FlowState = {
    provider,
    workspace_id: workspaceId,
    nonce: randomBytes(16).toString('base64url'),
    ...(photoFor ? { photoFor } : {}),
  };
  // Consent in its own tab: the callback hands the result to the opener and
  // closes that tab. Plain same-tab links omit it and keep the redirect.
  if (url.searchParams.get('popup') === '1') flow.popup = true;
  let challenge: string | undefined;
  if (provider === 'x') {
    flow.verifier = newVerifier();
    challenge = createHash('sha256').update(flow.verifier).digest('base64url');
  }

  // Public ids come from Supabase (mirrored from the mobile app), no Vercel
  // env to keep in sync. The route's own session authenticates the call.
  const { data: config } = await sb.functions.invoke('oauth-config', { method: 'GET' });
  const oauthConfig = (config ?? {}) as OAuthConfig;
  const redirect = redirectFor(provider, oauthConfig, origin);
  if (provider === 'tiktok_business') flow.redirectUri = redirect;

  let dest: string;
  try {
    dest = authorizeUrl({
      provider,
      config: oauthConfig,
      redirectUri: redirect,
      state: flow.nonce,
      challenge,
    });
  } catch (e) {
    return refuse(e instanceof Error ? e.message : 'That provider is not configured yet.');
  }

  // Phone or desktop, and in-app browser: where a connect that never comes
  // back was started.
  await logConnect(sb, provider, 'start', { workspaceId, detail: deviceOf(req.headers.get('user-agent')) });

  const res = NextResponse.redirect(dest);
  // 30 minutes: a TikTok login by SMS code, or a detour through the phone's
  // TikTok app (p247 resume), can outlast the old 10.
  res.cookies.set(FLOW_COOKIE, b64e(flow), cookieOpts(origin, 1800));
  return res;
}

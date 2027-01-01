/**
 * Proactive channel token refresh (refresh_token jobs).
 *
 * Publishers already refresh lazily at publish time via their ensureToken
 * helpers; this job does the same thing on a schedule so a token never
 * expires between queueing and publishing. It reuses the exact same
 * helpers (same rotation, same expires_at bookkeeping), so lazy and
 * proactive refresh can never disagree.
 *
 * Outcome policy:
 * - fresh token / successful rotation → job succeeds.
 * - auth-dead (revoked/expired refresh, missing secrets) → the channel is
 *   marked 'expired' with last_error so the UI prompts a reconnect, and the
 *   job succeeds (nothing to retry, a retry would fail identically).
 * - anything else (network, provider 5xx, rate limit) → throw, so the job
 *   backs off and retries.
 *
 * LinkedIn, Pinterest and Threads are also asked whether the login still works:
 * their tokens last for weeks, and the expiry date alone kept a cancelled login
 * 'connected' (and switched an expired one back on) until its renewal was due.
 */
import { rest, callRpc } from './db';
import { readSecret } from './db';import { restPatch } from './rest';
import { info, warn } from './logger';
import { reconnectMessage } from './channelAuth';
import { LIVE_CHECKED, looksLikeRefusedLogin, probeLogin, type LoginState } from './loginCheck';
import {
  tokenRow,
  bundleFor,
  type ChannelRow,
  type TokenRow,
} from './avatars';
import { ensureToken as ensureTikTokToken } from './tiktok';
import { ensureToken as ensureTikTokBusinessToken } from './tiktokBusiness';
import { ensureToken as ensureXToken } from './x';
import { ensureToken as ensureLinkedInToken } from './linkedin';
import { ensureToken as ensurePinterestToken } from './pinterest';
import { ensureToken as ensureYouTubeToken } from './youtube';
import { ensureSession as ensureBlueskySession } from './bsky';
import { ensureToken as ensureThreadsToken } from './threads';
import { ensureToken as ensureGmbToken } from './gmb';

/** Providers with a worker-side health check. Rotation helpers refresh the
 *  ones with a grant; Facebook and Instagram long-lived tokens have no refresh
 *  grant, so they get a cheap Graph read instead (see pingChannel). Mastodon
 *  and bot tokens get a live ping too. Threads is refreshable because nothing
 *  else extends its token: it dies 60 days after connect unless this job keeps
 *  it alive. */
export const REFRESHABLE_PROVIDERS = [
  'tiktok',
  'tiktok_business',
  'x',
  'linkedin',
  'pinterest',
  'youtube',
  'bluesky',
  'mastodon',
  'threads',
  'gmb',
  'instagram',
  'facebook',
] as const;

async function getChannel(channelId: string): Promise<ChannelRow | null> {
  const rows = await rest<ChannelRow[]>(
    `/rest/v1/connected_channels?id=eq.${encodeURIComponent(channelId)}` +
      `&select=id,workspace_id,provider,external_id,instance_url,metadata,oauth_app_id,status,channel_tokens(access_token_secret_id,refresh_token_secret_id,expires_at)` +
      `&limit=1`,
  );
  return rows?.[0] ?? null;
}

/** Live ping for providers that never rotate (bot tokens, Mastodon). Throws
 *  auth-flavoured errors so the shared catch below marks the channel expired. */
async function pingChannel(c: ChannelRow, t: TokenRow): Promise<void> {
  const secret = t.access_token_secret_id ? await readSecret(t.access_token_secret_id) : null;
  if (!secret) throw new Error('Token secrets missing, reconnect the channel.');
  if (c.provider === 'telegram') {
    const r = await fetch(`https://api.telegram.org/bot${secret}/getMe`);
    const j = (await r.json().catch(() => null)) as { ok?: boolean; description?: string } | null;
    if (!r.ok || !j?.ok) {
      throw new Error(`Telegram rejected the bot token (unauthorized): ${j?.description ?? r.status}. Reconnect the channel.`);
    }
    return;
  }
  if (c.provider === 'discord') {
    const r = await fetch('https://discord.com/api/v10/users/@me', {
      headers: { Authorization: `Bot ${secret}` },
    });
    if (r.status === 401 || r.status === 403) {
      throw new Error('Discord rejected the bot token (unauthorized), reconnect the channel.');
    }
    if (!r.ok) throw new Error(`Discord ping failed (${r.status})`);
    return;
  }
  // Facebook and Instagram long-lived tokens have no refresh grant. A cheap
  // Graph read is the only way to prove the login still works; Meta answers
  // 401 or error.code 190 when the user changed their password, removed the
  // app, or the token otherwise died.
  if (c.provider === 'instagram' || c.provider === 'facebook') {
    const label = c.provider === 'instagram' ? 'Instagram' : 'Facebook';
    const base =
      c.provider === 'instagram'
        ? 'https://graph.instagram.com/v27.0'
        : 'https://graph.facebook.com/v27.0';
    const r = await fetch(`${base}/me?fields=id`, {
      headers: { Authorization: `Bearer ${secret}` },
    });
    const j = (await r.json().catch(() => null)) as
      | { error?: { code?: number; message?: string; type?: string } }
      | null;
    const code = Number(j?.error?.code ?? 0);
    if (r.status === 401 || r.status === 403 || [102, 190, 463, 467].includes(code)) {
      throw new Error(`${label} session expired, reconnect the channel.`);
    }
    if (!r.ok) throw new Error(`${label} ping failed (${r.status}).`);
    return;
  }
  // Mastodon: same base normalization as the publisher.
  const host = String(c.instance_url ?? '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/+$/, '')
    .split('/')[0]
    .split('?')[0];
  if (!host || /\s/.test(host)) throw new Error('Mastodon channel missing its instance, reconnect the channel.');
  const r = await fetch(`https://${host}/api/v1/accounts/verify_credentials`, {
    headers: { Authorization: `Bearer ${secret}` },
  });
  if (r.status === 401 || r.status === 403) {
    throw new Error('Mastodon rejected the token (unauthorized), reconnect the channel.');
  }
  if (!r.ok) throw new Error(`Mastodon ping failed (${r.status})`);
}

/** Throws an auth-flavoured error only when the network refuses the login twice,
 *  with a forced renewal in between. */
async function proveLogin(
  c: ChannelRow,
  token: string,
  ensure: (b: any, force?: boolean) => Promise<string>,
): Promise<LoginState> {
  const first = await probeLogin(c.provider, token);
  if (first !== 'dead') return first;
  // Read the row again: the person may have reconnected while we asked.
  const now = await getChannel(c.id);
  if (!now) return 'unknown';
  const second = await probeLogin(c.provider, await ensure(bundleFor(now, tokenRow(now)), true));
  if (second === 'dead') throw new Error(`${c.provider} session expired, reconnect the channel.`);
  return second;
}

/** Networks where refreshChannelToken really asks whether the login works. */
const CHECKED_AFTER_REFUSAL = new Set([...LIVE_CHECKED, 'facebook', 'instagram', 'mastodon']);
const CHECK_GAP_MS = 10 * 60_000;
const lastCheck = new Map<string, number>();

/** A post was refused in a way that may mean a dead login: check it now, so the
 *  account is marked (bell, webhook) instead of failing post after post. */
export async function checkRefusedLogin(channelId: string, provider: string, message: string): Promise<void> {
  if (!channelId || !CHECKED_AFTER_REFUSAL.has(provider) || !looksLikeRefusedLogin(message)) return;
  const now = Date.now();
  if (now - (lastCheck.get(channelId) ?? 0) < CHECK_GAP_MS) return;
  if (lastCheck.size > 5000) lastCheck.clear();
  lastCheck.set(channelId, now);
  try {
    await refreshChannelToken(channelId);
  } catch (e: any) {
    warn(`login check ${provider} ${channelId}: no answer (${String(e?.message ?? e).slice(0, 120)})`);
  }
}

export async function refreshChannelToken(
  channelId: string,
): Promise<'refreshed' | 'skipped'> {
  const c = await getChannel(channelId);
  // Expired channels are retried too: Sync doubles as a repair button, and a
  // credential that was only marked dead by an earlier failed check (or a
  // transient provider outage) can come back valid.
  if (
    !c ||
    (c.status !== 'connected' && c.status !== 'expired' && c.status !== 'inactive')
  ) return 'skipped';
  if (!(REFRESHABLE_PROVIDERS as readonly string[]).includes(c.provider)) return 'skipped';

  /** Bell-notify owner+admins that this channel's auth is dead (p62). The DB
   *  function dedupes per channel/day; failures never break the refresh. */
  // Only the first failure tells people: the sweep keeps retrying expired
  // channels (so a false verdict heals itself) and must not re-notify.
  const notifyExpired = async (reason: string) => {
    if (c.status !== 'connected') return;
    await callRpc('notify_channel_expired', {
      p_workspace_id: c.workspace_id,
      p_channel_id: c.id,
      p_provider: c.provider,
      p_reason: reason,
    }).catch(() => {});
  };

  const t = tokenRow(c);
  if (!t.access_token_secret_id && !t.refresh_token_secret_id) {
    const reason = reconnectMessage(c.provider);
    await restPatch('connected_channels', c.id, {
      status: 'expired',
      last_error: reason,
    });
    await notifyExpired(reason);
    warn(`refresh ${c.provider}/${c.external_id}: no token secrets, marked expired`);
    return 'skipped';
  }

  const b = bundleFor(c, t);
  try {
    // Bot-token providers don't rotate, a live ping is the health check.
    // Meta long-lived tokens don't rotate either; a Graph /me read proves them.
    // Mastodon tokens don't expire; verify_credentials proves them.
    if (
      c.provider === 'telegram' ||
      c.provider === 'discord' ||
      c.provider === 'mastodon' ||
      c.provider === 'instagram' ||
      c.provider === 'facebook'
    ) {
      await pingChannel(c, t);
      await restPatch('connected_channels', c.id, {
        status: c.status === 'inactive' ? 'inactive' : 'connected',
        last_error: null,
        updated_at: new Date().toISOString(),
      });
      info(`refresh ${c.provider}/${c.external_id}: ping ok`);
      return 'refreshed';
    }
    let login: LoginState = 'alive';
    switch (c.provider) {
      case 'tiktok':
        await ensureTikTokToken(b);
        break;
      case 'tiktok_business':
        await ensureTikTokBusinessToken(b);
        break;
      case 'x':
        await ensureXToken(b);
        break;
      case 'linkedin':
        login = await proveLogin(c, await ensureLinkedInToken(b), ensureLinkedInToken);
        break;
      case 'pinterest':
        login = await proveLogin(c, await ensurePinterestToken(b), ensurePinterestToken);
        break;
      case 'youtube':
        await ensureYouTubeToken(b);
        break;
      case 'bluesky':
        await ensureBlueskySession(b);
        break;
      case 'threads':
        login = await proveLogin(c, await ensureThreadsToken(b), ensureThreadsToken);
        break;
      case 'gmb':
        await ensureGmbToken(b as any);
        break;
      default:
        return 'skipped';
    }
    // No clear answer never switches an expired channel back on.
    if (login === 'unknown' && c.status === 'expired') return 'skipped';
    // Touch the channel so "last checked" is visible; the helpers already
    // persisted any rotated secrets + expires_at. A pass clears an earlier
    // expired verdict, that is the health check actually repairing a channel.
    await restPatch('connected_channels', c.id, {
      status: c.status === 'inactive' ? 'inactive' : 'connected',
      last_error: null,
      updated_at: new Date().toISOString(),
    });
    info(`refresh ${c.provider}/${c.external_id}: ok`);
    return 'refreshed';
  } catch (e: any) {
    const msg = String(e?.message ?? e ?? 'refresh failed');
    // Whatever went wrong, the user only needs the reconnect cue; the raw
    // reason (provider error text, missing worker env keys) goes to the log.
    if (/expir|revok|reconnect|invalid_grant|invalid_token|__EXPIRED__|unauthorized/i.test(msg)) {
      const reason = reconnectMessage(c.provider);
      await restPatch('connected_channels', c.id, {
        status: 'expired',
        last_error: reason,
      });
      await notifyExpired(reason);
      warn(`refresh ${c.provider}/${c.external_id}: auth-dead, marked expired (${msg.slice(0, 120)})`);
      return 'skipped';
    }
    throw e;
  }
}

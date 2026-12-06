/**
 * One refresh at a time per channel, for every provider that rotates tokens.
 *
 * TikTok, LinkedIn and Pinterest hand back a new refresh token on refresh.
 * When two refreshes race (the 15-minute sweep, a publish, the app's Sync),
 * the loser sends a refresh token that was just replaced, gets invalid_grant,
 * and the channel is marked expired: a post fails and the user has to
 * reconnect for nothing. Same fix X has had since p121:
 *
 * - in this process, concurrent callers share one in-flight refresh;
 * - across processes, a short lease on channel_tokens (claim_token_refresh);
 * - under the lease the token row is re-read, so a refresh someone else just
 *   finished is reused instead of repeated;
 * - when a refresh is refused, the row is read once more: if another process
 *   rotated it meanwhile, its fresh token is used instead of failing.
 */
import { callRpc, readSecret, rest } from './db';

export interface TokenState {
  access_token_secret_id: string | null;
  refresh_token_secret_id: string | null;
  expires_at: string | null;
}

/** The bundle's copy of the token row, as publishers carry it. */
export interface BundleSecrets {
  access_secret_id: string | null;
  refresh_secret_id: string | null;
  expires_at: string | null;
}

/** Same margin every ensureToken uses: refresh 10 minutes before expiry. */
export const REFRESH_MARGIN_MS = 600_000;

const inflight = new Map<string, Promise<string>>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function tokenState(channelId: string): Promise<TokenState | null> {
  const rows = await rest<TokenState[]>(
    `/rest/v1/channel_tokens?channel_id=eq.${encodeURIComponent(channelId)}` +
      '&select=access_token_secret_id,refresh_token_secret_id,expires_at',
  ).catch(() => null);
  return rows?.[0] ?? null;
}

/** True when held. If the RPC is missing the in-process lock still covers us. */
async function claim(channelId: string): Promise<boolean> {
  try {
    return (await callRpc<boolean>('claim_token_refresh', { p_channel_id: channelId, p_seconds: 30 })) === true;
  } catch {
    return true;
  }
}

const live = (s: TokenState | null): boolean =>
  !!s?.expires_at && Date.parse(s.expires_at) > Date.now() + REFRESH_MARGIN_MS && !!s.access_token_secret_id;

/**
 * Refresh under the channel's lease. `refreshWith` gets the token row as it
 * is now and returns the new access token (it stores secrets and expiry).
 * `force` (the network just said 401) only accepts a token newer than the
 * bundle's.
 */
export function leasedRefresh(
  channelId: string,
  bundle: BundleSecrets,
  force: boolean,
  refreshWith: (s: TokenState) => Promise<string>,
): Promise<string> {
  const running = inflight.get(channelId);
  if (running) return running;
  const p = (async () => {
    // Someone else may be mid-refresh: wait for their lease (up to ~20s),
    // then use whatever they stored.
    let held = await claim(channelId);
    for (let i = 0; !held && i < 40; i++) {
      await sleep(500);
      held = await claim(channelId);
    }
    try {
      const now = (await tokenState(channelId)) ?? {
        access_token_secret_id: bundle.access_secret_id,
        refresh_token_secret_id: bundle.refresh_secret_id,
        expires_at: bundle.expires_at,
      };
      const rotated = now.expires_at !== bundle.expires_at;
      if (live(now) && (!force || rotated)) {
        const access = await readSecret(now.access_token_secret_id!);
        if (access) return access;
      }
      try {
        return await refreshWith(now);
      } catch (e) {
        // Refused: if the row moved on while we were out, use the new token.
        const again = await tokenState(channelId);
        if (again && again.expires_at !== now.expires_at && live(again)) {
          const access = await readSecret(again.access_token_secret_id!);
          if (access) return access;
        }
        throw e;
      }
    } finally {
      if (held) await callRpc('release_token_refresh', { p_channel_id: channelId }).catch(() => {});
    }
  })().finally(() => inflight.delete(channelId));
  inflight.set(channelId, p);
  return p;
}

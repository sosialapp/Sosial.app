/**
 * Does the network still accept this login? Asked with the cheapest read there is.
 *
 * LinkedIn, Pinterest and Threads logins live for weeks, so the saved expiry
 * says nothing about one the person (or the network) ended early. Only a clear
 * "this login is not valid" counts as dead: a missing permission, a rate limit
 * or an outage never does, because a false verdict makes people reconnect an
 * account that works.
 */
export type LoginState = 'alive' | 'dead' | 'unknown';

const READS: Record<string, string> = {
  linkedin: 'https://api.linkedin.com/v2/me',
  pinterest: 'https://api.pinterest.com/v5/user_account',
  threads: 'https://graph.threads.net/v1.0/me?fields=id',
};

/** Networks whose long-lived login needs a live check. */
export const LIVE_CHECKED = new Set(Object.keys(READS));

export async function probeLogin(provider: string, token: string): Promise<LoginState> {
  const url = READS[provider];
  if (!url) return 'unknown';
  let status = 0;
  let body: any = null;
  try {
    const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) });
    status = r.status;
    body = await r.json().catch(() => null);
  } catch {
    return 'unknown';
  }
  if (status >= 200 && status < 300) return 'alive';
  if (provider === 'linkedin') return status === 401 ? 'dead' : status === 403 ? 'alive' : 'unknown';
  // Pinterest also answers 401 when only a permission is missing (code 3).
  if (provider === 'pinterest') {
    return status === 401 && (Number(body?.code) === 2 || /authentication failed/i.test(String(body?.message ?? ''))) ? 'dead' : 'unknown';
  }
  return Number(body?.error?.code) === 190 ? 'dead' : 'unknown';
}

/** A publish error that may mean the login itself is gone (then worth a check). */
export function looksLikeRefusedLogin(message: string): boolean {
  return /expired|revoked|re-?connect|unauthorized|authentication failed|invalid.{0,20}token|access token|session has been invalidated|\b401\b/i.test(message);
}

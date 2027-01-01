/**
 * Google asks an app to cancel its access at Google right away when a person
 * disconnects YouTube (YouTube Developer Policies III.D.5). Deleting our copy
 * of the login is not enough.
 *
 * Two steps, because the login is gone from our side after a disconnect:
 *   const cancel = await googleLoginsToCancel(admin, ids);  // before
 *   ...disconnect...
 *   await cancel();                                         // after
 *
 * A channel still connected in another workspace shares its login, so Google
 * is told only when the last one goes. Best effort: a channel is disconnected
 * here whatever Google answers.
 *
 * The same file sits in supabase/functions/_shared and apps/web/src/lib; a
 * test keeps them identical.
 */

const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';

interface Login {
  channel: string;
  token: string;
}

// deno-lint-ignore no-explicit-any
type Admin = any;

/** True when Google cancelled it, or had already done so. */
export async function cancelAtGoogle(token: string): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch(REVOKE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token }).toString(),
        signal: AbortSignal.timeout(6_000),
      });
      // 400 is Google's "I don't know this login": already cancelled or ended.
      if (r.ok || r.status === 400) return true;
    } catch {
      /* try once more */
    }
  }
  return false;
}

export async function googleLoginsToCancel(admin: Admin, channelIds: string[]): Promise<() => Promise<void>> {
  const logins: Login[] = [];
  try {
    const { data } = channelIds.length
      ? await admin
          .from('connected_channels')
          .select('id, external_id, channel_tokens(access_token_secret_id, refresh_token_secret_id)')
          .in('id', channelIds)
          .eq('provider', 'youtube')
      : { data: [] };
    for (const row of data ?? []) {
      const t = Array.isArray(row.channel_tokens) ? row.channel_tokens[0] : row.channel_tokens;
      const secret = t?.refresh_token_secret_id ?? t?.access_token_secret_id;
      if (!secret) continue;
      const { data: token } = await admin.rpc('vault_read_secret', { secret_id: secret });
      if (typeof token === 'string' && token) logins.push({ channel: String(row.external_id), token });
    }
  } catch {
    /* nothing to cancel with */
  }
  return async () => {
    for (const login of logins) {
      try {
        const { data: others, error } = await admin
          .from('connected_channels')
          .select('id')
          .eq('provider', 'youtube')
          .eq('external_id', login.channel)
          .neq('status', 'revoked')
          .limit(1);
        // Not sure whether someone else still uses it: leave it alone.
        if (error || others?.length) continue;
        if (!(await cancelAtGoogle(login.token))) console.error('googleRevoke: Google did not answer, the login may still be listed there');
      } catch {
        /* the channel is still disconnected here */
      }
    }
  };
}

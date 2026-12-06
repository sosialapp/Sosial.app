/**
 * LinkedIn's versioned API (`LinkedIn-Version: YYYYMM`) only accepts versions
 * LinkedIn has released and not yet retired (about a year each), and it
 * answers anything else with 426 "Requested version … is not active". A fixed
 * version therefore breaks every so often. liFetch sends the request with the
 * newest month first and walks back month by month on that error, then keeps
 * the version that worked for the rest of the session.
 *
 * Same logic in src/utils/liVersion.ts (mobile) and supabase/functions/li-pages.
 */

/** The version the Sosial LinkedIn app's products are on (portal: 202505). */
const PREFERRED = (process.env.LI_VERSION ?? '202505').trim();
let active: string | null = null;

/** The preferred version first (the one the LinkedIn app's products are on),
 *  then this month and the 23 before it, newest first. */
export function liVersionCandidates(now: Date = new Date(), preferred = PREFERRED): string[] {
  const out: string[] = preferred ? [preferred] : [];
  for (let i = 0; i < 24; i++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    const v = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    if (v !== preferred) out.push(v);
  }
  return out;
}

/** True when LinkedIn rejected the request only because of the version. */
export async function isVersionRejected(r: Response): Promise<boolean> {
  if (r.status !== 426 && r.status !== 400) return false;
  try {
    const t = await r.clone().text();
    return /NONEXISTENT_VERSION|VERSION_MISSING|version\s+\S*\s*is not active|not an active version/i.test(t);
  } catch {
    return false;
  }
}

/** fetch() for api.linkedin.com/rest calls; sets LinkedIn-Version itself. */
export async function liFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const tryList = active ? [active] : liVersionCandidates();
  let last: Response | null = null;
  for (const v of tryList) {
    const headers = { ...((init.headers as Record<string, string>) ?? {}), 'LinkedIn-Version': v };
    const r = await fetch(url, { ...init, headers });
    if (await isVersionRejected(r)) {
      last = r;
      continue;
    }
    active = v;
    return r;
  }
  // The remembered version was retired mid-session: search again once.
  if (active && tryList.length === 1) {
    active = null;
    return liFetch(url, init);
  }
  return last as Response;
}

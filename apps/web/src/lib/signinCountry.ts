import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Record the country a signed-in user browses from, for the owner's admin
 * reports (Telegram bot). The value comes from Cloudflare's CF-IPCountry
 * request header, never from the browser, and set_my_country() only ever
 * writes the caller's own profile (and only when it changed or is a day old).
 *
 * Called from the app layout on every render, so it is throttled per user in
 * this process and never awaited: a slow or failed write must not delay or
 * break the page.
 */
const lastWrite = new Map<string, number>();
const EVERY_MS = 6 * 60 * 60 * 1000;

export function countryFromHeader(raw: string | null | undefined): string | null {
  const c = String(raw ?? '').trim().toUpperCase();
  // XX = unknown, T1 = Tor (Cloudflare's codes); neither is a country.
  return /^[A-Z]{2}$/.test(c) && c !== 'XX' && c !== 'T1' ? c : null;
}

export function recordSigninCountry(sb: SupabaseClient, userId: string, header: string | null, now = Date.now()): boolean {
  const country = countryFromHeader(header);
  if (!country) return false;
  const key = `${userId}:${country}`;
  const last = lastWrite.get(key);
  if (last !== undefined && now - last < EVERY_MS) return false;
  lastWrite.set(key, now);
  if (lastWrite.size > 5000) lastWrite.clear();
  void Promise.resolve(sb.rpc('set_my_country', { p_country: country })).catch(() => {});
  return true;
}

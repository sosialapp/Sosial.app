/**
 * Channels a new account picked on /start. Kept in localStorage as well as
 * the ?setup= URL because connecting goes out to the platform and comes back
 * to /channels?connected=..., which drops the query.
 */
export const SETUP_KEY = 'sosial_setup_picks';

export function readSetupPicks(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(SETUP_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 30) : [];
  } catch {
    return [];
  }
}

export function clearSetupPicks(): void {
  try {
    localStorage.removeItem(SETUP_KEY);
  } catch {}
}

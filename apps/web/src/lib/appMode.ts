/**
 * The app's modes: Social media (schedule, post, community, the main Sosial
 * features), Profile link (the link-in-bio page and its shop) and the CRM
 * (leads and customers; only teams that have it, see getCrm). One
 * account, one plan; the mode only decides what the rail and the masthead
 * show. Pure, so the middleware, server layout and client share it.
 *
 *   cookie sosial_mode = 'social' | 'link' | 'crm'   (the last mode used; default social)
 *
 * A page that belongs to one mode sets it (opening /link-page is Profile link
 * mode); shared pages (profile, channels, billing, team) keep the last one.
 */

export type AppMode = 'social' | 'link' | 'crm';

export const MODE_COOKIE = 'sosial_mode';

/** Where each mode starts. */
export const MODE_HOME: Record<AppMode, string> = { social: '/dashboard', link: '/link-page', crm: '/crm' };

export function cleanMode(raw: string | null | undefined): AppMode {
  return raw === 'link' || raw === 'crm' ? raw : 'social';
}

const SHARED = ['/profile', '/channels', '/billing', '/team', '/start', '/import'];

/** The mode a page belongs to, or null for pages both modes share. */
export function modeForPath(path: string): AppMode | null {
  const p = path.split('?')[0] || '/';
  if (p === '/link-page' || p.startsWith('/link-page/')) return 'link';
  if (p === '/crm' || p.startsWith('/crm/')) return 'crm';
  if (SHARED.some((s) => p === s || p.startsWith(`${s}/`))) return null;
  return 'social';
}

/** The cookie string a browser sets when the mode changes (a year, whole site). */
export function modeCookie(mode: AppMode): string {
  return `${MODE_COOKIE}=${mode}; path=/; max-age=31536000; samesite=lax`;
}

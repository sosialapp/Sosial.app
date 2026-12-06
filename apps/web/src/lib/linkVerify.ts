import type { LinkBlock } from './linkPage';

/**
 * The verified-owner badge (Sosial Pages phase 4, slice 5): which checked
 * social accounts a page may show it for. The accounts come from
 * link_page_identities() (p193): usernames the providers themselves
 * reported, for connected accounts on a paid plan. One counts for a page
 * when its username is the page's handle, or the page links to that very
 * profile as a social icon. Pure: shared by the public page, the editor and
 * the tests.
 */

export interface Identity {
  provider: string;
  username: string;
}

export const PROVIDER_NAMES: Record<string, string> = {
  instagram: 'Instagram', tiktok: 'TikTok', x: 'X', threads: 'Threads', youtube: 'YouTube',
  pinterest: 'Pinterest', bluesky: 'Bluesky', facebook: 'Facebook',
};

/** A username as the worker stores it: lowercased, no leading @, handle characters only ('' if not one). */
export function normalizeUsername(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const u = raw.trim().replace(/^@+/, '').toLowerCase();
  return /^[a-z0-9._-]{1,100}$/.test(u) ? u : '';
}

/** Paths on these sites that aren't anyone's profile. */
const NOT_PROFILES = new Set(['p', 'reel', 'reels', 'explore', 'stories', 'tv', 'i', 'home', 'intent', 'share', 'search', 'hashtag', 'watch', 'profile.php', 'pages', 'groups', 'events', 'pin']);

/** The account a profile link points at, or null when it isn't one we can match. */
export function profileOf(url: string | null): Identity | null {
  if (!url) return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/^(www|m|mobile)\./, '');
  const parts = u.pathname.split('/').filter(Boolean);
  const first = parts[0] ?? '';
  const at = (provider: string) => (first.startsWith('@') ? mk(provider, first) : null);
  const plain = (provider: string) => (first && !first.startsWith('@') && !NOT_PROFILES.has(first.toLowerCase()) ? mk(provider, first) : null);
  switch (host) {
    case 'instagram.com':
      return plain('instagram');
    case 'tiktok.com':
      return at('tiktok');
    case 'x.com':
    case 'twitter.com':
      return plain('x');
    case 'threads.net':
    case 'threads.com':
      return at('threads');
    case 'youtube.com':
      return at('youtube');
    case 'pinterest.com':
      return plain('pinterest');
    case 'facebook.com':
      return plain('facebook');
    case 'bsky.app':
      return first === 'profile' && parts[1] ? mk('bluesky', parts[1]) : null;
    default:
      return null;
  }
}

function mk(provider: string, raw: string): Identity | null {
  const username = normalizeUsername(raw);
  return username ? { provider, username } : null;
}

/** The checked accounts a page shows the badge for (none = no badge). */
export function verifiedAccounts(handle: string, blocks: Pick<LinkBlock, 'kind' | 'url' | 'visible'>[], accounts: Identity[]): Identity[] {
  const own = normalizeUsername(handle);
  const linked = blocks
    .filter((b) => b.kind === 'social' && b.visible)
    .map((b) => profileOf(b.url))
    .filter((x): x is Identity => !!x);
  const seen = new Set<string>();
  return accounts.filter((a) => {
    const key = `${a.provider}:${a.username}`;
    if (seen.has(key)) return false;
    const ok = a.username === own || linked.some((l) => l.provider === a.provider && l.username === a.username);
    if (ok) seen.add(key);
    return ok;
  });
}

/** What the badge says when tapped: "Owns @batik on Instagram and TikTok." */
export function badgeText(accounts: Identity[]): string {
  const byName = new Map<string, string[]>();
  for (const a of accounts) byName.set(a.username, [...(byName.get(a.username) ?? []), PROVIDER_NAMES[a.provider] ?? a.provider]);
  const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
  return `Owns ${list([...byName].map(([u, sites]) => `@${u} on ${list(sites)}`))}.`;
}

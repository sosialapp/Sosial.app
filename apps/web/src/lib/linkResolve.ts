import { isShortSoundcloud, soundcloudLanding } from './linkUrls';
import { isShortMapsLink, placeFromInput } from './linkBlocks';

/**
 * Follows a short SoundCloud share link (on.soundcloud.com/AbC123) to the
 * page it stands for, so it can play as a player. Server only: a browser
 * can't read a cross-site redirect. Only SoundCloud's own hosts are followed,
 * and only a soundcloud.com page is accepted at the end. When the last stop
 * answers with a page rather than a redirect, its og:url / canonical says
 * where it is. Null when it can't be told (the link then stays a button).
 */

const HOPS = new Set(['on.soundcloud.com', 'soundcloud.app.goo.gl', 'soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com']);
const MAX_HOPS = 4;
const cache = new Map<string, { url: string | null; at: number }>();
const DAY = 24 * 60 * 60 * 1000;

function fromPage(html: string): string | null {
  const og = html.match(/<meta[^>]+property=["']og:url["'][^>]+content=["']([^"']+)["']/i)?.[1]
    ?? html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:url["']/i)?.[1];
  const canonical = html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i)?.[1];
  return soundcloudLanding(og) ?? soundcloudLanding(canonical);
}

export async function resolveShortLink(raw: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  if (!isShortSoundcloud(raw)) return null;
  let at = new URL(/^https?:/i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`);
  at.protocol = 'https:';
  const key = at.toString();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < DAY) return hit.url;

  let found: string | null = null;
  try {
    for (let i = 0; i < MAX_HOPS; i += 1) {
      const res = await fetchImpl(at.toString(), {
        redirect: 'manual',
        headers: { 'user-agent': 'Mozilla/5.0 (compatible; SosialLinkBot/1.0)', accept: 'text/html' },
        signal: AbortSignal.timeout(5000),
      });
      const location = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && location) {
        const landed = soundcloudLanding(location);
        const next = new URL(location, at);
        // A soundcloud.com page that isn't another hop of the short link: done.
        if (landed && next.hostname.toLowerCase() !== 'on.soundcloud.com') { found = landed; break; }
        if (!HOPS.has(next.hostname.toLowerCase()) || next.protocol !== 'https:') break;
        at = next;
        continue;
      }
      if (res.ok) found = fromPage((await res.text()).slice(0, 200_000));
      break;
    }
  } catch {
    found = null;
  }
  // Remember answers, and a miss only briefly (a network blip shouldn't stick).
  cache.set(key, { url: found, at: found ? Date.now() : Date.now() - DAY + 5 * 60 * 1000 });
  if (cache.size > 500) cache.delete(cache.keys().next().value as string);
  return found;
}

/* ------------------------------------------------------- Google Maps --- */

const MAPS_HOPS = /^(maps\.app\.goo\.gl|goo\.gl|consent\.google\.com|(www\.|maps\.)?google\.[a-z.]{2,8})$/i;
const mapsCache = new Map<string, { place: string | null; at: number }>();

/** The place a Google Maps address names, or null when it names none (a short link, a bare page). */
function placeOf(url: URL): string | null {
  if (!/(^|\.)google\.[a-z.]+$/i.test(url.hostname)) return null;
  const place = placeFromInput(url.toString());
  return place && !/^https?:\/\//i.test(place) ? place : null;
}

/**
 * Follows a short Google Maps share link (maps.app.goo.gl/AbC, goo.gl/maps/AbC)
 * to the place it stands for: a name or address ("Pavilion Kuala Lumpur")
 * or "lat,lng". Server only, like the SoundCloud one. Only Google's own
 * hosts are followed (a consent page's continue= address too). Null when
 * it can't be told; the editor then asks for the address.
 */
export async function resolveMapsLink(raw: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  if (!isShortMapsLink(raw)) return null;
  let at = new URL(/^https?:/i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`);
  at.protocol = 'https:';
  const key = at.toString();
  const hit = mapsCache.get(key);
  if (hit && Date.now() - hit.at < DAY) return hit.place;

  let found: string | null = null;
  try {
    for (let i = 0; i < 5; i += 1) {
      const res = await fetchImpl(at.toString(), {
        redirect: 'manual',
        headers: { 'user-agent': 'Mozilla/5.0 (compatible; SosialLinkBot/1.0)', accept: 'text/html' },
        signal: AbortSignal.timeout(5000),
      });
      const location = res.headers.get('location');
      if (!(res.status >= 300 && res.status < 400 && location)) break;
      let next = new URL(location, at);
      if (!MAPS_HOPS.test(next.hostname) || next.protocol !== 'https:') break;
      // An EU consent page carries the real address in continue=.
      if (next.hostname.toLowerCase() === 'consent.google.com') {
        const cont = next.searchParams.get('continue');
        if (!cont) break;
        next = new URL(cont);
        if (!MAPS_HOPS.test(next.hostname) || next.protocol !== 'https:') break;
      }
      found = placeOf(next);
      if (found) break;
      at = next;
    }
  } catch {
    found = null;
  }
  mapsCache.set(key, { place: found, at: found ? Date.now() : Date.now() - DAY + 5 * 60 * 1000 });
  if (mapsCache.size > 500) mapsCache.delete(mapsCache.keys().next().value as string);
  return found;
}

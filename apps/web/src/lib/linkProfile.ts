import { cleanQr, cleanQrLook, type QrLook } from './linkQr';

/**
 * The profile header (Sosial Pages phase 4, slice 1): who the page belongs
 * to, beyond the name, bio and picture it always had.
 *
 *   link_pages.profile (p189)  { headline?, location?, cover?, header?, avatar? }
 *
 *   headline  a line under the name ("Founder & Creative Technologist")
 *   location  where they are ("Kuala Lumpur")
 *   cover     a picture or a short muted clip across the top; the profile
 *             picture overlaps its bottom edge
 *   header    'side': the picture beside the name instead of above it
 *             'hero': the picture fills the top of the page, fading into
 *             it, with a big name over its lower edge
 *             'poster': a big name first, then a large picture under it
 *             'blob': a large picture in a rounded blob, a big name under it
 *             (the last three show the picture large, signed full size, and
 *             take the place of a cover)
 *   avatar    'hide': no profile picture (the letter isn't drawn either)
 *   badge     show the verified-owner badge when the page qualifies
 *             (lib/linkVerify, p193); on its own it shows nothing
 *   socials   'bottom': the social icon row sits under the links instead of
 *             under the bio
 *
 * Unset = the header pages had before (picture, name, bio, stacked).
 * Pure: shared by the editor, the public page and the tests.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const PROFILE_MAX = { headline: 80, location: 60 } as const;

export interface PageCover {
  kind: 'image' | 'video';
  media_id: string;
}

export type HeaderLayout = 'side' | 'hero' | 'poster' | 'blob';
export const HEADER_LAYOUTS: readonly HeaderLayout[] = ['side', 'hero', 'poster', 'blob'];
/** Layouts that show the profile picture large (signed full size; no cover). */
export const isBigHeader = (h: HeaderLayout | undefined): h is 'hero' | 'poster' | 'blob' => h === 'hero' || h === 'poster' || h === 'blob';

export interface PageProfile {
  headline?: string;
  location?: string;
  cover?: PageCover;
  header?: HeaderLayout;
  avatar?: 'hide';
  badge?: true;
  socials?: 'bottom';
  /** The QR wheel's slices (lib/linkQr): 'page' or block ids, in order. */
  qr?: string[];
  /** How the QR wheel looks: colours, caption, centre logo, the page's own slice (lib/linkQr). */
  qrLook?: QrLook;
}

/** One line of text: no line breaks or control characters, trimmed, capped. */
function line(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined;
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim();
  return s || undefined;
}

export function cleanProfile(raw: unknown): PageProfile {
  if (!raw || typeof raw !== 'object') return {};
  const r = raw as Record<string, unknown>;
  const out: PageProfile = {};
  const headline = line(r.headline, PROFILE_MAX.headline);
  if (headline) out.headline = headline;
  const location = line(r.location, PROFILE_MAX.location);
  if (location) out.location = location;
  const c = r.cover as Record<string, unknown> | null | undefined;
  if (c && typeof c === 'object' && (c.kind === 'image' || c.kind === 'video') && typeof c.media_id === 'string' && UUID.test(c.media_id)) {
    out.cover = { kind: c.kind, media_id: c.media_id };
  }
  if (HEADER_LAYOUTS.includes(r.header as HeaderLayout)) out.header = r.header as HeaderLayout;
  if (r.avatar === 'hide') out.avatar = 'hide';
  if (r.badge === true) out.badge = true;
  if (r.socials === 'bottom') out.socials = 'bottom';
  const qr = cleanQr(r.qr);
  if (qr) out.qr = qr;
  const qrLook = cleanQrLook(r.qrLook);
  if (qrLook) out.qrLook = qrLook;
  return out;
}

/**
 * True when the page sets anything that changes the header's layout (so pages
 * without it render exactly as before). The badge switch doesn't (the badge
 * sits beside the name in either header), nor does where the icons go.
 */
export const hasProfile = (p: PageProfile) => Object.keys(p).some((k) => k !== 'badge' && k !== 'socials' && k !== 'qr' && k !== 'qrLook');

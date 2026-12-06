/**
 * Settings for this Sosial instance, from selfhost/.env (baked in at build
 * time, so change them and rebuild the web image). Nothing here points at
 * any server you don't run.
 *
 *   NEXT_PUBLIC_SITE_URL       https://social.example.com (required in production)
 *   NEXT_PUBLIC_SUPPORT_EMAIL  where "Report this page" and help links go (optional)
 *   NEXT_PUBLIC_PRIVACY_URL    your privacy policy (optional)
 *   NEXT_PUBLIC_TERMS_URL      your terms of service (optional)
 */

/** The address people reach this instance on, without a trailing slash. */
export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL?.trim() || 'http://localhost:3000').replace(/\/+$/, '');

/** SITE_URL without the scheme, for display: social.example.com */
export const SITE_HOST = (() => {
  try {
    return new URL(SITE_URL).host;
  } catch {
    return SITE_URL.replace(/^https?:\/\//, '');
  }
})();

export const SUPPORT_EMAIL = process.env.NEXT_PUBLIC_SUPPORT_EMAIL?.trim() || '';
export const PRIVACY_URL = process.env.NEXT_PUBLIC_PRIVACY_URL?.trim() || '';
export const TERMS_URL = process.env.NEXT_PUBLIC_TERMS_URL?.trim() || '';

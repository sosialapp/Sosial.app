import { SITE_URL } from '@/lib/instance';

/**
 * Where "Go to Sosial" points.
 *
 * Today this is the in-app dashboard, the middleware routes signed-out
 * visitors to /login and members straight to /dashboard, so one link is
 * correct for both states. To serve the app on its own host, set
 * NEXT_PUBLIC_DASHBOARD_URL (e.g. https://app.example.com) and every entry
 * button follows with no code change.
 */
export function dashboardUrl(): string {
  const env = process.env.NEXT_PUBLIC_DASHBOARD_URL?.trim();
  if (env) return env.replace(/\/+$/, '');
  return '/dashboard';
}

/**
 * The address people reach the app on, for redirects and OAuth callbacks.
 * Self-hosted behind a proxy (output: 'standalone'), req.url carries the
 * container's bind address (https://0.0.0.0:3000), which no provider has
 * registered, so Pinterest and the rest reject the redirect. The proxy's
 * forwarded host, or the browser's Host, is the real one; NEXT_PUBLIC_SITE_URL
 * covers a proxy that sends neither.
 */
export function publicOrigin(req: Request): string {
  const url = new URL(req.url);
  const first = (v: string | null) => (v ?? '').split(',')[0].trim();
  const host = first(req.headers.get('x-forwarded-host')) || first(req.headers.get('host'));
  const proto = first(req.headers.get('x-forwarded-proto')) || url.protocol.replace(/:$/, '');
  const bindAddress = /^(0\.0\.0\.0|\[::\])(:\d+)?$/;
  if (host && !bindAddress.test(host)) return `${proto}://${host}`;
  const site = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (site) return site.replace(/\/+$/, '');
  return url.origin;
}

/** Canonical origin of this instance (SITE_URL from lib/instance), for OAuth callbacks. */
export function siteUrl(): string {
  return SITE_URL;
}

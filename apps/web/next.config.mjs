import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));

/** Your Supabase host, so next/image may optimise files from its Storage. */
const SUPABASE_HOST = (() => {
  try {
    return new URL(process.env.NEXT_PUBLIC_SUPABASE_URL || '').hostname;
  } catch {
    return '';
  }
})();

/** The media store's host (S3_ENDPOINT, or R2 when only R2_ACCOUNT_ID is set). */
const S3_IMAGE_PATTERN = (() => {
  try {
    const u = new URL(process.env.S3_ENDPOINT || '');
    return { protocol: u.protocol.replace(':', ''), hostname: u.hostname, ...(u.port ? { port: u.port } : {}) };
  } catch {
    return null;
  }
})();

/**
 * Content-Security-Policy. What it buys:
 *  - scripts only from this origin (no injected <script src=evil>), no
 *    plugins, no <base> hijack, forms post only here, no framing elsewhere;
 *  - frames only for video/audio embeds (the blog, link page players).
 * Deliberate allowances, each needed by a feature:
 *  - script 'unsafe-inline': Next's inline bootstrap scripts. Nonces would
 *    force every page (marketing included) to render dynamically.
 *  - connect https:/wss:: the media pickers download from per-file signed
 *    hosts (Google Photos, OneDrive/SharePoint, Canva exports, Dropbox, R2
 *    presigned uploads) that can't be listed ahead of time.
 *  - img/media https:: user media and provider avatars from many CDNs.
 *  - the Google tag hosts (googletagmanager, doubleclick, googleadservices,
 *    gstatic): the GTM container and the Google Ads tags it loads.
 * Stripe Checkout and every OAuth sign-in are full-page navigations, which
 * CSP doesn't restrict, so neither needs an entry.
 */
const isDev = process.env.NODE_ENV !== 'production';
// Google's own CSP guidance for the Google tag / Google Ads: the container
// (googletagmanager) then loads viewthroughconversion and conversion_async
// from the doubleclick / googleadservices hosts, gtag helpers from gstatic,
// and a conversion-linker iframe from td.doubleclick.net.
const GOOGLE_TAG_SCRIPT = [
  'https://*.googletagmanager.com',
  'https://*.google-analytics.com',
  'https://*.googleadservices.com',
  'https://*.doubleclick.net',
  'https://www.google.com',
  'https://google.com',
  'https://www.gstatic.com',
];
const CSP = [
  "default-src 'self'",
  // static.cloudflareinsights.com: Cloudflare injects its Web Analytics
  // beacon into every page at the edge.
  `script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com https://challenges.cloudflare.com https://js.hcaptcha.com https://*.hcaptcha.com https://connect.facebook.net ${GOOGLE_TAG_SCRIPT.join(' ')}${isDev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://*.hcaptcha.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  "media-src 'self' data: blob: https:",
  `connect-src 'self' https: wss: blob: data:${isDev ? ' ws: http://localhost:* http://127.0.0.1:*' : ''}`,
  "frame-src 'self' https://www.facebook.com https://challenges.cloudflare.com https://*.hcaptcha.com https://www.youtube-nocookie.com https://www.youtube.com https://player.vimeo.com https://open.spotify.com https://w.soundcloud.com https://embed.music.apple.com https://www.tiktok.com https://www.instagram.com https://assets.pinterest.com https://td.doubleclick.net https://www.google.com https://www.googletagmanager.com",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  // The MCP consent form posts to us and we 303 back to the client's callback;
  // browsers apply form-action to that redirect, so Claude's hosts are listed.
  "form-action 'self' https://claude.ai https://claude.com",
  "frame-ancestors 'self'",
  ...(isDev ? [] : ['upgrade-insecure-requests']),
].join('; ');

const nextConfig = {
  // Title, description and share tags go in <head> for every visitor. Next
  // would stream them to the end of the page, where crawlers that do not run
  // scripts (GPTBot, ClaudeBot, PerplexityBot) miss them.
  htmlLimitedBots: /.*/,
  reactStrictMode: true,
  // Dev only: the badge's default corner covers the menu's fold button.
  devIndicators: { position: 'bottom-right' },
  // Self-hosted (Docker) output: .next/standalone ships the server plus only
  // the traced node_modules, so the runtime image needs no `npm install`.
  // Vercel ignores this setting.
  output: 'standalone',
  outputFileTracingRoot: root,
  images: {
    // AVIF first (roughly half the bytes of WebP for the hero render).
    formats: ['image/avif', 'image/webp'],
    // Optimized copies stay for a week: a signed link-page URL is stable for
    // two days, so repeat visits reuse the same resized AVIF/WebP.
    minimumCacheTTL: 60 * 60 * 24 * 7,
    remotePatterns: [
      // Link-page media: signed objects from the media store and Supabase Storage.
      { protocol: 'https', hostname: '**.r2.cloudflarestorage.com' },
      ...(S3_IMAGE_PATTERN ? [S3_IMAGE_PATTERN] : []),
      ...(SUPABASE_HOST ? [{ protocol: 'https', hostname: SUPABASE_HOST, pathname: '/storage/v1/**' }] : []),
    ],
  },
  // Native module — keep it out of the server bundle so the platform picks the
  // right prebuilt binary (used by the server-side watermark compositor).
  serverExternalPackages: ['sharp'],
  // Don't advertise the framework in every response.
  poweredByHeader: false,
  async headers() {
    return [
      {
        // Baseline hardening for every page.
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: CSP },
          { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          // No other site may frame Sosial (clickjacking on billing/settings).
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(self "https://js.stripe.com")' },
        ],
      },
      {
        // /public images (brand marks, bolt). Not content-hashed, so a day
        // fresh plus a week of background revalidation rather than immutable.
        source: '/:all*(svg|png|jpg|jpeg|webp|avif|ico)',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=604800' }],
      },
    ];
  },
};

export default nextConfig;

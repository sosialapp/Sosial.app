/**
 * The web app only serves /render/design to a browser holding this cookie
 * (apps/web/src/lib/renderKey.ts). A cookie, not a header, so the secret only
 * goes to your web app, never to the font or image hosts the page loads.
 * Unset SOSIAL_RENDER_KEY = no cookie (local dev with the key unset on web too).
 */
export const RENDER_COOKIE = 'sosial_render';

export async function withRenderKey(ctx, site) {
  const key = process.env.SOSIAL_RENDER_KEY || '';
  if (!key) return ctx;
  const url = new URL(site);
  await ctx.addCookies([{
    name: RENDER_COOKIE,
    value: key,
    domain: url.hostname,
    path: '/',
    httpOnly: true,
    secure: url.protocol === 'https:',
    sameSite: 'Lax',
  }]);
  return ctx;
}

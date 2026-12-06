import type { Metadata } from 'next';
import DesignRender from './DesignRender';
import { requireRenderKey } from '@/lib/renderKey';

export const metadata: Metadata = { title: 'Sosial', robots: { index: false, follow: false } };

/**
 * Headless render target for Studio designs: apps/renderer screenshots it
 * for server-side Studio downloads and the MCP render tools. The design never travels in the
 * URL for real use: the caller injects it as window.__SOSIAL_RENDER__
 * before load (Playwright addInitScript), so nothing private is logged.
 * ?d=<base64url DesignInput> is accepted for small previews. Production only
 * serves this page to the renderer's cookie (lib/renderKey.ts).
 */
/** Every font a Studio design can pick (same list the PNG export embeds). */
const STUDIO_FONTS =
  'https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;700&family=Plus+Jakarta+Sans:wght@400;500;700;800&family=Space+Grotesk:wght@400;700&family=Playfair+Display:wght@400;700;900&family=Crimson+Pro:wght@400;700&family=Poppins:wght@400;700&family=JetBrains+Mono:wght@400;700&family=Anton&display=block';

export default async function RenderDesignPage() {
  await requireRenderKey();
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-page-custom-font -- headless render target only */}
      <link rel="stylesheet" href={STUDIO_FONTS} />
      <DesignRender />
    </>
  );
}

import 'server-only';
import { timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';

/**
 * The headless render page (/render/design) draws Studio cards with no plan
 * or watermark check. It exists for the renderer's headless browser, not for
 * people: left public, anyone could feed it a design with showWatermark:false
 * and screenshot a clean card. The renderer sends SOSIAL_RENDER_KEY as the
 * `sosial_render` cookie (apps/renderer/src/renderKey.mjs).
 *
 * Unset key = open (local dev). selfhost/setup.sh generates one.
 */
export const RENDER_COOKIE = 'sosial_render';

export async function hasRenderKey(): Promise<boolean> {
  const key = process.env.SOSIAL_RENDER_KEY ?? '';
  if (!key) return true;
  const got = (await cookies()).get(RENDER_COOKIE)?.value ?? '';
  const a = Buffer.from(got);
  const b = Buffer.from(key);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** 404 for anyone but the headless renderer. */
export async function requireRenderKey(): Promise<void> {
  if (!(await hasRenderKey())) notFound();
}

/**
 * One-tap posting to Substack Notes. Substack has no posting API, so at post
 * time Sosial opens Substack's own composer with the text filled in and the
 * person presses Post there.
 *
 * Shared source: apps/web/src/lib/substack.ts is the original and
 * src/utils/substack.ts (mobile) is a byte-identical copy (the web image
 * builds from apps/web alone). src/utils/substack.test.ts fails when they
 * differ. Pure, no imports.
 */

/** Networks the person posts to with one tap instead of the server. */
export const ONE_TAP_PROVIDERS: readonly string[] = ['substack'];

export const isOneTap = (provider: string): boolean => ONE_TAP_PROVIDERS.includes(provider);

/** Longer addresses get cut or refused on the way; the copied text covers it. */
const MAX_URL = 8000;

/** Substack's composer. `filled` is false when the text only travels by copy. */
export function substackComposeUrl(text: string): { url: string; filled: boolean } {
  const base = 'https://substack.com/compose';
  const body = text.trim();
  if (!body) return { url: base, filled: false };
  let url: string;
  try {
    url = `${base}?text=${encodeURIComponent(body)}`;
  } catch {
    // Half an emoji (a caption cut in the middle of one) cannot be encoded.
    return { url: base, filled: false };
  }
  return url.length > MAX_URL ? { url: base, filled: false } : { url, filled: true };
}

/** The target of a post that waits for the person, if any. */
export function readyTarget<T extends { status: string }>(targets: readonly T[] | null | undefined): T | null {
  return targets?.find((t) => t.status === 'ready') ?? null;
}

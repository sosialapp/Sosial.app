import { CAPABILITIES } from './compat';
import type { AiVariant } from './ai';

/**
 * First-post step (/start/post) rules, kept apart from the page so they can be
 * tested. The step publishes straight away only to channels that need nothing
 * beyond text and, at most, one photo or video. TikTok's own choices (audience,
 * brand disclosure) are on the page too, and YouTube takes its title from the
 * first line, as Create does. The rest open in Create with the post filled in:
 * Pinterest (a board), Google Business, Substack (the person posts it), and
 * article channels (a title).
 */
const CREATE_ONLY = new Set(['gmb', 'substack']);

export type FirstPostRoute = 'quick' | 'create';

export function firstPostRoute(provider: string): FirstPostRoute {
  const cap = CAPABILITIES[provider];
  if (!cap || CREATE_ONLY.has(provider)) return 'create';
  if (cap.boardRequired || cap.titleRequired || cap.article) return 'create';
  return 'quick';
}

/** Whether this channel can't publish without a photo or video (Instagram). */
export function needsMedia(provider: string): boolean {
  return CAPABILITIES[provider]?.requiresMedia === true;
}

/** Whether this channel takes nothing but video (YouTube). */
export function needsVideo(provider: string): boolean {
  return CAPABILITIES[provider]?.requiresVideo === true;
}

/** Remembers which workspace said "later", so connecting never nags twice. */
export const FIRST_POST_SKIP_COOKIE = 'sosial_first_post_skip';

/**
 * Whether a connect that just finished should go on to the first post instead
 * of ending on the Channels list. Only for a workspace that has never sent
 * anything and has not said "later".
 */
export function goToFirstPost(a: {
  connected?: string;
  error?: string;
  hasLiveChannel: boolean;
  hasPosted: boolean;
  skipped: boolean;
}): boolean {
  return !!a.connected && !a.error && a.hasLiveChannel && !a.hasPosted && !a.skipped;
}

/** The text limit of a channel, or null when it has none worth checking. */
export function textLimit(provider: string): number | null {
  return CAPABILITIES[provider]?.limits.text ?? null;
}

/** The first picked channel the post is too long for, if any. */
export function tooLongFor(body: string, providers: string[]): { provider: string; n: number; max: number } | null {
  const n = [...body].length;
  for (const p of providers) {
    const max = textLimit(p);
    if (max != null && n > max) return { provider: p, n, max };
  }
  return null;
}

/**
 * One caption for every picked channel: the AI adapts a version per channel,
 * so take the one written for the strictest limit (it fits everywhere).
 */
export function pickVariant(variants: AiVariant[], providers: string[]): AiVariant | null {
  if (!variants.length) return null;
  const strict = [...providers]
    .filter((p) => textLimit(p) != null)
    .sort((a, b) => (textLimit(a) ?? 0) - (textLimit(b) ?? 0))[0];
  return variants.find((v) => v.platform === strict) ?? variants[0];
}

/** Tomorrow at `hour`:00 in the browser's own time zone. */
export function tomorrowAt(hour: number, now = new Date()): Date {
  const d = new Date(now);
  d.setDate(d.getDate() + 1);
  d.setHours(hour, 0, 0, 0);
  return d;
}

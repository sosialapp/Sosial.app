/**
 * Publish-time tags (p250): the bridge between a target's stored
 * `options.tags` and each publisher. The format rules live in ./mentions
 * (generated copy of packages/core/src/mentions.ts).
 */
import { applyMentionText, parseTags, planMentions, type MentionPlan, type PostTag } from './mentions';
import { restPatch } from './rest';

/** What happened to a target's tags, stored as `options.tagResult`. */
export interface TagResult {
  /** Handles that went out as working mentions (links, facets, org mentions). */
  linked: string[];
  /** Instagram photo tags that Instagram accepted. */
  photo: string[];
  /** Handles that went out as plain text. */
  plain: string[];
  /** Handles this network does not use. */
  skipped: string[];
  /**
   * Instagram: whether the photo tags held ('tagged') or Instagram refused
   * them and the post went out with @mentions in the caption instead ('text').
   */
  feed?: 'tagged' | 'text';
  story?: 'tagged' | 'text';
  /** Instagram's refusal, when a fallback ran. */
  note?: string;
}

interface TaggableBundle {
  target: { caption: string | null; options: any };
  post: { body: string };
}

/** The target's tagged people (empty for posts without tags). */
export function tagsOf(b: { target: { options: any } }): PostTag[] {
  return parseTags(b?.target?.options?.tags);
}

/**
 * A copy of the bundle whose caption (and thread head) carries the tags as
 * mentions. `rendered` holds resolved forms keyed by lowercased handle.
 */
export function withMentionText<B extends TaggableBundle>(b: B, plan: MentionPlan, rendered: Record<string, string> = {}): B {
  if (!plan.tags.some((t) => t.text || rendered[t.handle.toLowerCase()])) return b;
  const caption = applyMentionText(b.target.caption ?? b.post.body ?? '', plan, rendered);
  const options = { ...(b.target.options ?? {}) };
  const thread = Array.isArray(options.thread) ? [...options.thread] : null;
  if (thread && thread.length > 1) {
    thread[0] = applyMentionText(String(thread[0] ?? ''), plan, rendered);
    options.thread = thread;
  }
  return { ...b, target: { ...b.target, caption, options } };
}

/** Summary of a plan; `resolved` lists handles whose link really formed. */
export function tagResultOf(plan: MentionPlan, resolved?: Set<string>): TagResult {
  const out: TagResult = { linked: [], photo: [], plain: [], skipped: [] };
  for (const t of plan.tags) {
    if (t.kind === 'skip') out.skipped.push(t.handle);
    else if (t.kind === 'photo') out.photo.push(t.handle);
    else if (t.kind === 'plain') out.plain.push(t.handle);
    else if (!resolved || resolved.has(t.handle.toLowerCase())) out.linked.push(t.handle);
    else out.plain.push(t.handle);
  }
  return out;
}

/**
 * Networks whose mentions are plain text in the caption, no lookup needed:
 * X, Threads and Telegram link `@handle` natively; YouTube, TikTok,
 * Pinterest and Facebook cannot tag through their APIs. The dispatcher
 * applies these before the publisher runs.
 */
export const TEXT_ONLY_TAG_PROVIDERS = new Set(['x', 'threads', 'telegram', 'youtube', 'tiktok', 'tiktok_business', 'pinterest', 'facebook']);

/** Apply text-only tags for `provider`; null when the target has none. */
export function textOnlyTags<B extends TaggableBundle>(provider: string, b: B): { bundle: B; result: TagResult } | null {
  if (!TEXT_ONLY_TAG_PROVIDERS.has(provider)) return null;
  const tags = tagsOf(b);
  if (!tags.length) return null;
  const plan = planMentions(provider, tags);
  return { bundle: withMentionText(b, plan), result: tagResultOf(plan) };
}

/** Keep the outcome next to the tags (best-effort, never fails a publish). */
export async function recordTagResult(targetId: string, options: unknown, result: TagResult | null | undefined): Promise<void> {
  if (!result) return;
  try {
    const base = options && typeof options === 'object' ? (options as Record<string, unknown>) : {};
    await restPatch('post_targets', targetId, { options: { ...base, tagResult: result } });
  } catch {}
}

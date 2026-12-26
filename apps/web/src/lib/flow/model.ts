import { LIST_PROVIDERS } from '@/lib/channelPosts';
import { DM_COMMENTER_PROVIDERS } from '@/lib/directMessages';
import {
  matchesKeywords,
  providerCanReply,
  renderTemplate,
  type AutoReplyChannel,
  type AutoReplyScope,
  type RuleValues,
} from '@/lib/autoReply';

/**
 * A flow is an auto-reply rule drawn as steps: when (channel, comments or
 * messages, which posts), if (the words), then (a reply, a message, or both).
 * This file is the only place that knows how a rule and its steps map.
 */
export type FlowStep = 'when' | 'if' | 'reply' | 'dm';

/** What the person who edits a flow still has to fill in, in step order. */
export type FlowGap = { step: FlowStep; key: 'needChannel' | 'needPosts' | 'needWords' | 'needReply' | 'needDm' };

/** GMB comments are reviews of the place, not of a post. */
export const canPickPosts = (provider: string) => LIST_PROVIDERS.has(provider) && providerCanReply('comment', provider) && provider !== 'gmb';

export function triggersFor(provider: string): AutoReplyScope[] {
  const c = providerCanReply('comment', provider);
  const m = providerCanReply('message', provider);
  return [...(c ? (['comments'] as const) : []), ...(m ? (['messages'] as const) : []), ...(c && m ? (['both'] as const) : [])];
}

export const canDmCommenter = (provider: string) => DM_COMMENTER_PROVIDERS.has(provider);

/** Which "then" steps the flow has, and the rule fields behind each. */
export function thenSteps(r: Pick<RuleValues, 'scope' | 'comment_action'>): ('reply' | 'dm')[] {
  if (r.scope === 'messages') return ['reply'];
  if (r.comment_action === 'both') return ['reply', 'dm'];
  return r.comment_action === 'dm' ? ['dm'] : ['reply'];
}

/** The text of a step. A DM-only rule keeps its message in reply_text (p251). */
export function stepText(r: RuleValues, step: 'reply' | 'dm'): { text: string; variants: string[] } {
  return step === 'dm' && r.comment_action === 'both'
    ? { text: r.dm_text ?? '', variants: r.dm_variants ?? [] }
    : { text: r.reply_text, variants: r.reply_variants ?? [] };
}

export function withStepText(r: RuleValues, step: 'reply' | 'dm', text: string, variants: string[]): RuleValues {
  return step === 'dm' && r.comment_action === 'both'
    ? { ...r, dm_text: text, dm_variants: variants }
    : { ...r, reply_text: text, reply_variants: variants };
}

/** Add or remove a "then" step without losing what the other one says. */
export function setThen(r: RuleValues, next: { reply: boolean; dm: boolean }): RuleValues {
  const reply = thenSteps(r).includes('reply') ? stepText(r, 'reply') : { text: '', variants: [] };
  const dm = thenSteps(r).includes('dm') ? stepText(r, 'dm') : { text: '', variants: [] };
  if (next.reply && next.dm) {
    return { ...r, comment_action: 'both', reply_text: reply.text, reply_variants: reply.variants, dm_text: dm.text, dm_variants: dm.variants };
  }
  const keep = next.dm ? dm : reply;
  return { ...r, comment_action: next.dm ? 'dm' : 'reply', reply_text: keep.text, reply_variants: keep.variants, dm_text: null, dm_variants: [] };
}

/** Move the flow to another channel, keeping only what that channel can do. */
export function setChannel(r: RuleValues, ch: AutoReplyChannel): RuleValues {
  const can = triggersFor(ch.provider);
  const next: RuleValues = {
    ...r,
    channel_id: ch.id,
    only_posts: ch.id === r.channel_id ? r.only_posts ?? [] : [],
    scope: can.includes(r.scope) ? r.scope : can[0] ?? 'comments',
  };
  return thenSteps(next).includes('dm') && !canDmCommenter(ch.provider) ? setThen(next, { reply: true, dm: false }) : next;
}

export function setTrigger(r: RuleValues, scope: AutoReplyScope): RuleValues {
  const next = { ...r, scope, only_posts: scope === 'messages' ? [] : r.only_posts ?? [] };
  return scope === 'messages' ? { ...setThen(r, r.comment_action === 'dm' ? { reply: false, dm: true } : { reply: true, dm: false }), scope, comment_action: 'reply', only_posts: [] } : next;
}

/** `picking`: "chosen posts" is selected but no post is ticked yet. */
export function flowGaps(r: RuleValues, picking = false): FlowGap[] {
  const gaps: FlowGap[] = [];
  if (!r.channel_id) gaps.push({ step: 'when', key: 'needChannel' });
  else if (picking && r.scope !== 'messages' && !r.only_posts?.length) gaps.push({ step: 'when', key: 'needPosts' });
  if (!r.keywords.length) gaps.push({ step: 'if', key: 'needWords' });
  for (const s of thenSteps(r)) {
    if (!stepText(r, s).text.trim()) gaps.push({ step: s, key: s === 'dm' ? 'needDm' : 'needReply' });
  }
  return gaps;
}

export type TryResult =
  | { state: 'none' | 'person' }
  | { state: 'match'; reply: string | null; dm: string | null };

/** What the worker would do with this text (autoReply.ts there has the same order). */
export function tryFlow(r: RuleValues, body: string, kind: 'comment' | 'message', who: { name: string; platform: string }): TryResult {
  if (matchesKeywords(body, r.escalate_keywords, 'word', 'any')) return { state: 'person' };
  if (!matchesKeywords(body, r.keywords, r.match_mode, r.keyword_mode)) return { state: 'none' };
  const say = (t: string) => renderTemplate(t, { ...who, handle: who.name, body });
  const steps = thenSteps(r);
  if (kind === 'message') {
    // A message is answered with the message text when the rule has one.
    return { state: 'match', reply: say(stepText(r, steps.includes('dm') ? 'dm' : 'reply').text), dm: null };
  }
  return {
    state: 'match',
    reply: steps.includes('reply') ? say(stepText(r, 'reply').text) : null,
    dm: steps.includes('dm') ? say(stepText(r, 'dm').text) : null,
  };
}

/** A name for a flow nobody named. */
export function autoName(r: Pick<RuleValues, 'keywords'>): string {
  return r.keywords.slice(0, 3).join(', ').slice(0, 80);
}

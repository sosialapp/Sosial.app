import { describe, expect, it } from 'vitest';
import { DEFAULT_RULE, validateRuleInput, type RuleValues } from '@/lib/autoReply';
import { autoName, canPickPosts, flowGaps, setChannel, setThen, setTrigger, stepText, thenSteps, triggersFor, tryFlow } from './model';

const rule = (o: Partial<RuleValues> = {}): RuleValues => ({ ...DEFAULT_RULE, name: 'Price', channel_id: 'ig', keywords: ['price'], reply_text: 'Sent, {{first_name}}!', ...o });
const both = rule({ comment_action: 'both', dm_text: 'Here: example.com', dm_variants: ['Hello: example.com'] });
const ana = { name: 'Ana Reyes', platform: 'instagram' };

describe('flow steps', () => {
  it('turns the message step on and off without losing the other text', () => {
    const on = setThen(rule(), { reply: true, dm: true });
    expect(thenSteps(on)).toEqual(['reply', 'dm']);
    expect(stepText(on, 'reply').text).toBe('Sent, {{first_name}}!');
    const dmOnly = setThen(both, { reply: false, dm: true });
    expect(dmOnly).toMatchObject({ comment_action: 'dm', reply_text: 'Here: example.com', reply_variants: ['Hello: example.com'], dm_text: null });
    expect(stepText(dmOnly, 'dm').text).toBe('Here: example.com');
    expect(setThen(both, { reply: true, dm: false })).toMatchObject({ comment_action: 'reply', reply_text: 'Sent, {{first_name}}!', dm_text: null });
  });

  it('keeps only what a channel can do', () => {
    expect(triggersFor('youtube')).toEqual(['comments']);
    expect(triggersFor('instagram')).toEqual(['comments', 'messages', 'both']);
    const moved = setChannel({ ...both, only_posts: ['p1'] }, { id: 'yt', provider: 'youtube', handle: null, display_name: 'A', status: 'connected' });
    expect(moved).toMatchObject({ channel_id: 'yt', comment_action: 'reply', only_posts: [] });
    expect(canPickPosts('gmb')).toBe(false);
    expect(canPickPosts('instagram')).toBe(true);
  });

  it('drops chosen posts when it answers messages', () => {
    expect(setTrigger(rule({ only_posts: ['p1'] }), 'messages')).toMatchObject({ scope: 'messages', only_posts: [], comment_action: 'reply' });
    expect(setTrigger(rule({ only_posts: ['p1'] }), 'both').only_posts).toEqual(['p1']);
  });

  it('says what is missing, in order', () => {
    expect(flowGaps(rule())).toEqual([]);
    expect(flowGaps(rule(), true).map((g) => g.key)).toEqual(['needPosts']);
    expect(flowGaps({ ...DEFAULT_RULE, comment_action: 'both' }).map((g) => g.key)).toEqual(['needChannel', 'needWords', 'needReply', 'needDm']);
  });
});

describe('trying a flow', () => {
  it('answers a comment in public and by message', () => {
    expect(tryFlow(both, 'What is the price?', 'comment', ana)).toEqual({ state: 'match', reply: 'Sent, Ana!', dm: 'Here: example.com' });
    expect(tryFlow({ ...both, scope: 'both' }, 'price', 'message', ana)).toEqual({ state: 'match', reply: 'Here: example.com', dm: null });
  });
  it('stays quiet, or leaves it to a person', () => {
    expect(tryFlow(both, 'Nice photo', 'comment', ana)).toEqual({ state: 'none' });
    expect(tryFlow({ ...both, escalate_keywords: ['refund'] }, 'price or refund', 'comment', ana)).toEqual({ state: 'person' });
  });
});

describe('chosen posts on a saved rule', () => {
  const save = (o: Record<string, unknown>) => {
    const r = validateRuleInput({ ...rule(), ...o });
    return r.ok ? r.value : r.error;
  };
  it('keeps them for comments, clears them for messages, leaves them alone when unsaid', () => {
    expect(save({ only_posts: ['a', 'a', ' b '] })).toMatchObject({ only_posts: ['a', 'b'] });
    expect(save({ only_posts: ['a'], scope: 'messages' })).toMatchObject({ only_posts: [] });
    expect(save({ only_posts: ['a'], channel_id: null })).toMatchObject({ only_posts: [] });
    expect(save({})).not.toHaveProperty('only_posts');
    expect(save({ only_posts: Array.from({ length: 51 }, (_, i) => `p${i}`) })).toMatch(/Pick up to 50/);
  });
  it('names a flow after its words', () => expect(autoName(rule({ keywords: ['a', 'b', 'c', 'd'] }))).toBe('a, b, c'));
});

import { describe, expect, it } from 'vitest';
import { planMentions } from './mentions';
import { tagResultOf, tagsOf, textOnlyTags, withMentionText } from './tags';
import { igCreateTagged, igTagState } from './meta';

const bundle = (caption: string | null, options: any = {}, body = 'Body text') => ({
  target: { caption, options },
  post: { body },
});

describe('withMentionText', () => {
  it('adds mentions to the caption and the thread head only', () => {
    const b = bundle('Hello', { tags: ['alice'], thread: ['Part one', 'Part two'] });
    const out = withMentionText(b, planMentions('x', tagsOf(b)));
    expect(out.target.caption).toBe('Hello\n\n@alice');
    expect(out.target.options.thread).toEqual(['Part one\n\n@alice', 'Part two']);
    // The stored bundle is untouched.
    expect(b.target.caption).toBe('Hello');
    expect(b.target.options.thread[0]).toBe('Part one');
  });
  it('falls back to the post body and leaves untagged bundles alone', () => {
    const b = bundle(null, { tags: ['@bobby'] });
    expect(withMentionText(b, planMentions('telegram', tagsOf(b))).target.caption).toBe('Body text\n\n@bobby');
    const none = bundle('Hi');
    expect(withMentionText(none, planMentions('x', tagsOf(none)))).toBe(none);
    const ig = bundle('Hi', { tags: ['alice'] });
    expect(withMentionText(ig, planMentions('instagram', tagsOf(ig)))).toBe(ig);
  });
});

describe('textOnlyTags', () => {
  it('applies to the plain-text networks only', () => {
    const b = bundle('Hi', { tags: ['alice', 'bob@mastodon.social'] });
    const x = textOnlyTags('x', b)!;
    expect(x.bundle.target.caption).toBe('Hi\n\n@alice bob@mastodon.social');
    expect(x.result).toEqual({ linked: ['alice'], photo: [], plain: ['bob@mastodon.social'], skipped: [] });
    expect(textOnlyTags('facebook', b)!.result.plain).toEqual(['alice', 'bob@mastodon.social']);
    for (const p of ['instagram', 'bluesky', 'mastodon', 'linkedin', 'vk', 'discord', 'wordpress']) expect(textOnlyTags(p, b)).toBeNull();
    expect(textOnlyTags('x', bundle('Hi'))).toBeNull();
  });
});

describe('tagResultOf', () => {
  it('counts unresolved links as plain', () => {
    const plan = planMentions('vk', [{ handle: 'durov' }, { handle: 'ghost' }]);
    expect(tagResultOf(plan, new Set(['durov']))).toEqual({ linked: ['durov'], photo: [], plain: ['ghost'], skipped: [] });
  });
});

describe('Instagram photo tags', () => {
  const tags = [{ handle: 'alice' }, { handle: 'bob@mastodon.social' }];

  it('sends user_tags with positions on photos', async () => {
    const calls: Record<string, string>[] = [];
    const state = igTagState(tags, 'Caption');
    const id = await igCreateTagged(async (p) => (calls.push(p), 'c1'), (c) => ({ image_url: 'u', caption: c ?? 'Caption' }), state, true);
    expect(id).toBe('c1');
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0].user_tags)).toEqual([{ username: 'alice', x: 0.5, y: 0.5 }]);
    expect(calls[0].caption).toBe('Caption');
    expect(state.mode).toBe('tagged');
  });

  it('stories and reels send usernames only', async () => {
    const calls: Record<string, string>[] = [];
    await igCreateTagged(async (p) => (calls.push(p), 's1'), () => ({ media_type: 'STORIES' }), igTagState(tags, ''), false);
    expect(JSON.parse(calls[0].user_tags)).toEqual([{ username: 'alice' }]);
  });

  it('retries once without tags and with @mentions in the caption', async () => {
    const calls: Record<string, string>[] = [];
    const state = igTagState(tags, 'Story caption');
    const create = async (p: Record<string, string>) => {
      calls.push(p);
      if (p.user_tags) throw new Error('Invalid parameter: user_tags');
      return 's2';
    };
    const build = (c: string | null) => ({ media_type: 'STORIES', image_url: 'u', caption: c ?? 'Story caption' });
    expect(await igCreateTagged(create, build, state, false)).toBe('s2');
    expect(calls).toHaveLength(2);
    expect(calls[1].user_tags).toBeUndefined();
    expect(calls[1].caption).toBe('Story caption\n\n@alice');
    expect(state.mode).toBe('text');
    expect(state.note).toContain('user_tags');
    // Later containers of the same publish skip the tags straight away.
    await igCreateTagged(create, build, state, false);
    expect(calls).toHaveLength(3);
    expect(calls[2].user_tags).toBeUndefined();
  });

  it('does not swallow rate limits', async () => {
    const state = igTagState(tags, '');
    const create = async () => {
      throw new Error('(#4) Application request limit reached');
    };
    await expect(igCreateTagged(create, () => ({}), state, true)).rejects.toThrow(/request limit/);
    expect(state.mode).toBe('tagged');
  });

  it('skips the dance when no tag fits Instagram', async () => {
    const calls: Record<string, string>[] = [];
    await igCreateTagged(async (p) => (calls.push(p), 'x'), (c) => ({ caption: c ?? 'C' }), igTagState([{ handle: 'a@b.org' }], 'C'), true);
    expect(calls).toEqual([{ caption: 'C' }]);
  });
});

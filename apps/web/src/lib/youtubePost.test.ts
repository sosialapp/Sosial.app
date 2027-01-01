import { describe, expect, it } from 'vitest';
import { LOCALES } from './i18n/locales';
import { youtubePostMessages } from './i18n/youtubePost';
import { cleanTitle, EMPTY_YOUTUBE_CHOICE, firstLine, youtubeOfTargets, youtubeTargetOptions } from './youtubePost';

describe('YouTube settings in the web composer', () => {
  it('saves who can see the video on every YouTube post, and only there', () => {
    expect(youtubeTargetOptions(EMPTY_YOUTUBE_CHOICE, ['youtube', 'x'])).toEqual({ youtube: { ytPrivacy: 'public' } });
    expect(youtubeTargetOptions({ title: ' My <video> ', privacy: 'unlisted' }, ['youtube'])).toEqual({
      youtube: { ytPrivacy: 'unlisted', ytTitle: 'My video' },
    });
    expect(youtubeTargetOptions({ title: 'x', privacy: 'private' }, ['x', 'tiktok'])).toEqual({});
  });

  it('starts an edit from what was saved, and gives the same back', () => {
    const options = { ytPrivacy: 'private', ytTitle: 'Launch', ytMadeForKids: false, ytTags: ['a'], ytCategoryId: '27', cover_path: 'ws/c.jpg' };
    const choice = youtubeOfTargets([{ provider: 'x', options: { ytPrivacy: 'public' } }, { provider: 'youtube', options }]);
    const { cover_path: _cover, ...own } = options;
    expect(youtubeTargetOptions(choice, ['youtube'])).toEqual({ youtube: own });
  });

  it('never makes a hidden video public when channels differ', () => {
    const at = (ytPrivacy?: string) => ({ provider: 'youtube', options: ytPrivacy ? { ytPrivacy } : null });
    expect(youtubeOfTargets([at('public'), at('unlisted')]).privacy).toBe('unlisted');
    expect(youtubeOfTargets([at('private'), at(), at('unlisted')]).privacy).toBe('private');
    expect(youtubeOfTargets([at('odd')]).privacy).toBe('public');
    expect(youtubeOfTargets([])).toEqual(EMPTY_YOUTUBE_CHOICE);
  });

  it('keeps titles inside what YouTube takes', () => {
    expect(cleanTitle('a'.repeat(140))).toHaveLength(100);
    expect(firstLine('\n Hello  there \nsecond line')).toBe('Hello there');
  });

  it('has every word in every language', () => {
    const want = Object.keys(youtubePostMessages.en).sort();
    for (const l of LOCALES) {
      expect(Object.keys(youtubePostMessages[l]).sort()).toEqual(want);
      for (const v of Object.values(youtubePostMessages[l])) expect(v).toBeTruthy();
      expect(Object.values(youtubePostMessages[l]).join('')).not.toContain('—');
    }
  });
});

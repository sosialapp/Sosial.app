import { describe, expect, it } from 'vitest';
import {
  PaygPostInputError,
  normalizePaygPlatform,
  parsePaygPostInput,
  parsePaygScheduledFor,
  paygMediaLimitError,
} from './paygPostInput';

const ACC = '11111111-1111-4111-8111-111111111111';
const IMG = 'https://cdn.example.com/photo.jpg';
const VID = 'https://cdn.example.com/video.mp4';

describe('parsePaygPostInput', () => {
  it('maps Zernio platform names and aliases', () => {
    expect(normalizePaygPlatform('twitter')).toBe('x');
    expect(normalizePaygPlatform('x')).toBe('x');
    expect(normalizePaygPlatform('googlebusiness')).toBeNull();
    expect(normalizePaygPlatform('dev.to')).toBeNull();
    expect(normalizePaygPlatform('nope')).toBeNull();
  });

  it('maps Instagram Story and Reel contentType', () => {
    const story = parsePaygPostInput({
      content: 'story text',
      mediaItems: [{ type: 'image', url: IMG }],
      platforms: [{ platform: 'instagram', accountId: ACC, platformSpecificData: { contentType: 'story' } }],
    });
    expect(story.targets[0].format).toBe('story');
    expect(story.targets[0].options).toEqual({});

    const reel = parsePaygPostInput({
      content: 'reel',
      mediaItems: [{ type: 'video', url: VID }],
      platforms: [{ platform: 'instagram', accountId: ACC, platformSpecificData: { contentType: 'reel', shareToFeed: false } }],
    });
    expect(reel.targets[0].format).toBe('reel');
    expect(reel.targets[0].options.igShareToFeed).toBe(false);
  });

  it('maps Facebook Story and Reel plus unsupported notices', () => {
    const parsed = parsePaygPostInput({
      content: 'fb',
      mediaItems: [{ type: 'video', url: VID }],
      platforms: [{
        platform: 'facebook',
        accountId: ACC,
        platformSpecificData: { contentType: 'reel', title: 'Reel title', firstComment: 'first' },
      }],
    });
    expect(parsed.targets[0].format).toBe('reel');
    expect(parsed.warnings.some((w) => w.includes('title'))).toBe(true);
    expect(parsed.warnings.some((w) => w.includes('firstComment'))).toBe(true);
  });

  it('maps Threads ghost format, topic tag and threadItems', () => {
    const ghost = parsePaygPostInput({
      content: 'boo',
      platforms: [{ platform: 'threads', accountId: ACC, platformSpecificData: { contentType: 'ghost', topic_tag: '#Ghost.Stories' } }],
    });
    expect(ghost.targets[0].format).toBe('ghost');
    expect(ghost.targets[0].options.threadsTopic).toBe('GhostStories');

    const thread = parsePaygPostInput({
      platforms: [{
        platform: 'threads',
        accountId: ACC,
        platformSpecificData: {
          threadItems: [
            { content: 'one', mediaItems: [{ type: 'image', url: IMG }] },
            { content: 'two' },
          ],
        },
      }],
    });
    expect(thread.targets[0].options.thread).toEqual(['one', 'two']);
    expect(thread.targets[0].caption).toBe('one');
    expect(thread.targets[0].media).toEqual([{ url: IMG, type: 'image' }]);
  });

  it('maps TikTok settings from root and per-platform with entry winning', () => {
    const parsed = parsePaygPostInput({
      content: 'tiktok',
      mediaItems: [{ type: 'image', url: IMG }, { type: 'image', url: IMG + '?2' }],
      tiktokSettings: {
        privacy_level: 'PUBLIC_TO_EVERYONE',
        allow_comment: true,
        allow_duet: true,
        allow_stitch: false,
        content_preview_confirmed: true,
        express_consent_given: true,
      },
      platforms: [{
        platform: 'tiktok',
        accountId: ACC,
        platformSpecificData: {
          description: 'Full photo caption',
          photo_cover_index: 1,
          media_type: 'photo',
          tiktokSettings: { allow_comment: false, privacyLevel: 'SELF_ONLY' },
        },
      }],
    });
    const t = parsed.targets[0];
    expect(t.format).toBe('photo');
    expect(t.options).toMatchObject({
      ttPrivacy: 'SELF_ONLY',
      ttDisableComment: true,
      ttDisableDuet: false,
      ttDisableStitch: true,
      ttCoverIndex: 1,
      ttDescription: 'Full photo caption',
    });
  });

  it('accepts camelCase TikTok settings and brand disclosure', () => {
    const parsed = parsePaygPostInput({
      content: 'brand',
      mediaItems: [{ type: 'video', url: VID }],
      platforms: [{
        platform: 'tiktok',
        accountId: ACC,
        platformSpecificData: {
          privacyLevel: 'SELF_ONLY',
          allowComment: true,
          videoCoverTimestampMs: 2500,
          commercialContentType: 'brand_organic',
        },
      }],
    });
    expect(parsed.targets[0].options).toMatchObject({
      ttPrivacy: 'SELF_ONLY',
      ttDisableComment: false,
      ttBrandOrganic: true,
      ttCoverMs: 2500,
    });
  });

  it('rejects TikTok Creator Inbox drafts instead of publishing them publicly', () => {
    expect(() => parsePaygPostInput({
      content: 'draft',
      mediaItems: [{ type: 'video', url: VID }],
      platforms: [{ platform: 'tiktok', accountId: ACC, platformSpecificData: { draft: true } }],
    })).toThrow(PaygPostInputError);
  });

  it('maps YouTube title, visibility, category, kids flag and root tags', () => {
    const parsed = parsePaygPostInput({
      content: 'First line\nMore description',
      tags: ['#api', 'node.js,api', 'too-long-...'.padEnd(101, 'x')],
      mediaItems: [{ type: 'video', url: VID, thumbnail: IMG }],
      platforms: [{
        platform: 'youtube',
        accountId: ACC,
        platformSpecificData: {
          title: 'My video title',
          visibility: 'unlisted',
          categoryId: '27',
          madeForKids: false,
        },
      }],
    });
    expect(parsed.targets[0].format).toBe('video');
    expect(parsed.targets[0].options).toMatchObject({
      ytTitle: 'My video title',
      ytPrivacy: 'unlisted',
      ytCategoryId: '27',
      ytMadeForKids: false,
      ytTags: ['api', 'node.js'],
    });
  });

  it('supports customContent and customMedia per target', () => {
    const parsed = parsePaygPostInput({
      platforms: [
        { platform: 'twitter', accountId: ACC, customContent: 'only x', customMedia: [{ type: 'image', url: IMG }] },
        { platform: 'threads', accountId: '22222222-2222-4222-8222-222222222222', customContent: 'only threads' },
      ],
    });
    expect(parsed.targets[0].caption).toBe('only x');
    expect(parsed.targets[0].media).toEqual([{ url: IMG, type: 'image' }]);
    expect(parsed.targets[1].caption).toBe('only threads');
    expect(parsed.targets[1].media).toEqual([]);
  });

  it('merges the same account listed for feed and story with identical media', () => {
    const parsed = parsePaygPostInput({
      content: 'same',
      mediaItems: [{ type: 'image', url: IMG }],
      platforms: [
        { platform: 'instagram', accountId: ACC },
        { platform: 'instagram', accountId: ACC, platformSpecificData: { contentType: 'story' } },
      ],
    });
    expect(parsed.targets).toHaveLength(1);
    expect(parsed.targets[0].format).toBe('post+story');
  });

  it('rejects the same account with different customMedia', () => {
    expect(() => parsePaygPostInput({
      content: 'same',
      mediaItems: [{ type: 'image', url: IMG }],
      platforms: [
        { platform: 'instagram', accountId: ACC },
        { platform: 'instagram', accountId: ACC, customMedia: [{ type: 'image', url: IMG + '?story' }], platformSpecificData: { contentType: 'story' } },
      ],
    })).toThrow(/listed twice with different/);
  });

  it('allows drafts with no platforms and empty content when media is attached', () => {
    expect(parsePaygPostInput({ isDraft: true }).targets).toEqual([]);
    const noText = parsePaygPostInput({
      mediaItems: [{ type: 'image', url: IMG }],
      platforms: [{ platform: 'facebook', accountId: ACC }],
    });
    expect(noText.content).toBe('');
  });

  it('warns on root platformSpecificData and unknown platform fields', () => {
    const parsed = parsePaygPostInput({
      content: 'hi',
      platformSpecificData: { contentType: 'story' },
      platforms: [{ platform: 'linkedin', accountId: ACC, platformSpecificData: { poll: { question: 'q' } } }],
    });
    expect(parsed.warnings[0]).toContain('root-level');
    expect(parsed.warnings.some((w) => w.includes('poll'))).toBe(true);
  });

  it('maps LinkedIn and Pinterest options', () => {
    const parsed = parsePaygPostInput({
      content: 'hi',
      platforms: [
        {
          platform: 'linkedin',
          accountId: ACC,
          platformSpecificData: { link: 'https://example.com', linkTitle: 'Example' },
        },
        {
          platform: 'pinterest',
          accountId: '22222222-2222-4222-8222-222222222222',
          platformSpecificData: { boardId: 'b1', title: 'Pin title', link: 'https://pin.example', coverImageKeyFrameTime: 3 },
        },
      ],
    });
    expect(parsed.targets[0].options).toMatchObject({ linkUrl: 'https://example.com', linkTitle: 'Example' });
    expect(parsed.targets[1].options).toMatchObject({ pinBoardId: 'b1', pinTitle: 'Pin title', pinLink: 'https://pin.example', pinCoverKeyFrameTime: 3 });
  });

  it('rejects removed non-OAuth platforms and article fields', () => {
    expect(() => parsePaygPostInput({
      content: 'hi',
      platforms: [{ platform: 'bluesky', accountId: ACC }],
    })).toThrow(/unsupported/);
    expect(() => parsePaygPostInput({
      title: 'Post title',
      article: { html: '<p>Hello</p>', markdown: 'Hello' },
      platforms: [{ platform: 'ghost', accountId: ACC }],
    })).toThrow();
  });
});

describe('parsePaygScheduledFor', () => {
  it('reads an offset-less datetime in the request timezone', () => {
    expect(parsePaygScheduledFor('2026-12-18T09:30:00', 'Asia/Kuala_Lumpur')).toBe('2026-12-18T01:30:00.000Z');
    expect(parsePaygScheduledFor('2026-07-01 09:00', 'America/New_York')).toBe('2026-07-01T13:00:00.000Z');
    expect(parsePaygScheduledFor('2026-12-18T09:30:00+08:00')).toBe('2026-12-18T01:30:00.000Z');
  });
});

describe('paygMediaLimitError', () => {
  it('matches worker media capabilities', () => {
    expect(paygMediaLimitError('tiktok', Array(36).fill('image'))).toMatch(/35/);
    expect(paygMediaLimitError('tiktok', ['image', 'video'])).toMatch(/mix/);
    expect(paygMediaLimitError('youtube', ['image'])).toMatch(/video/);
    expect(paygMediaLimitError('youtube', ['video'])).toBeNull();
    expect(paygMediaLimitError('instagram', Array(20).fill('image'))).toBeNull();
  });
});

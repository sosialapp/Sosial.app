import { describe, expect, it } from 'vitest';
import {
  businessMaxCount,
  businessProfileFields,
  businessVideoFields,
  parseBusinessText,
} from './tiktokBusiness';

describe('TikTok Business helpers', () => {
  it('preserves 19 digit ids as strings before JSON parsing', () => {
    const parsed = parseBusinessText(
      '{"code":0,"data":{"comments":[{"comment_id":7300000000000000001,"video_id":"7300000000000000002","text":"hi"}]}}',
    );
    expect(parsed.data.comments[0].comment_id).toBe('7300000000000000001');
    expect(parsed.data.comments[0].video_id).toBe('7300000000000000002');
  });

  it('builds profile fields from granted scopes only', () => {
    expect(businessProfileFields(['user.info.basic'])).toEqual(['display_name', 'profile_image']);
    expect(
      businessProfileFields([
        'user.info.username',
        'user.info.stats',
        'user.account.type',
      ]),
    ).toContain('username');
    expect(businessProfileFields(['user.info.stats'])).toContain('followers_count');
    expect(businessProfileFields(['user.info.basic'])).not.toContain('followers_count');
  });

  it('adds video insight fields only when video.insights is granted', () => {
    expect(businessVideoFields(['video.list'])).not.toContain('favorites');
    expect(businessVideoFields(['video.list', 'video.insights'])).toContain('favorites');
  });

  it('clamps max_count to TikTok Business range [1, 20]', () => {
    expect(businessMaxCount(undefined)).toBe(20);
    expect(businessMaxCount(0)).toBe(1);
    expect(businessMaxCount(30)).toBe(20);
    expect(businessMaxCount(50)).toBe(20);
    expect(businessMaxCount(12)).toBe(12);
    expect(businessMaxCount(Number.NaN)).toBe(20);
  });
});

import { describe, expect, it } from 'vitest';
import {
  businessOptionsOf,
  businessPhotoPostInfo,
  businessVideoPostInfo,
  publishIdOf,
  readPublishStatus,
} from './tiktokBusinessPublish';

describe('TikTok Business publishing', () => {
  it('opens comments, duets and stitches for posts made outside the composer', () => {
    const tt = businessOptionsOf({}, null);
    expect(tt.disableComment).toBe(false);
    expect(tt.disableDuet).toBe(false);
    expect(tt.disableStitch).toBe(false);
    expect(tt.brandOrganic).toBe(false);
    expect(tt.brandContent).toBe(false);
  });

  it('keeps the composer choices when the post carries them', () => {
    const tt = businessOptionsOf({ ttPrivacy: 'SELF_ONLY', ttDisableComment: true, ttBrandOrganic: true }, null);
    expect(tt.privacy).toBe('SELF_ONLY');
    expect(tt.disableComment).toBe(true);
    expect(tt.disableDuet).toBe(false);
    expect(tt.brandOrganic).toBe(true);
  });

  it('builds the video post_info with the required brand flags', () => {
    const info = businessVideoPostInfo(businessOptionsOf({ ttCoverMs: 1500 }, null), 'Hello #sosial');
    expect(info).toEqual({
      caption: 'Hello #sosial',
      disable_comment: false,
      disable_duet: false,
      disable_stitch: false,
      is_brand_organic: false,
      is_branded_content: false,
      thumbnail_offset: 1500,
    });
  });

  it('sends a privacy level only when it is one TikTok accepts', () => {
    expect(businessVideoPostInfo(businessOptionsOf({ ttPrivacy: 'SELF_ONLY' }, null), 'x').privacy_level).toBe('SELF_ONLY');
    expect(businessVideoPostInfo(businessOptionsOf({ ttPrivacy: 'NOPE' }, null), 'x')).not.toHaveProperty('privacy_level');
  });

  it('caps the video caption at 2200 characters', () => {
    const info = businessVideoPostInfo(businessOptionsOf({}, null), 'a'.repeat(3000));
    expect(String(info.caption).length).toBe(2200);
  });

  it('builds the photo post_info with a short title and full caption, no duet or stitch', () => {
    const info = businessPhotoPostInfo(businessOptionsOf({}, null), 'First line\nSecond line');
    expect(info.title).toBe('First line');
    expect(info.caption).toBe('First line\nSecond line');
    expect(info.is_brand_organic).toBe(false);
    expect(info.is_branded_content).toBe(false);
    expect(info).not.toHaveProperty('disable_duet');
    expect(info).not.toHaveProperty('disable_stitch');
  });

  it('reads the publish id from either key', () => {
    expect(publishIdOf({ share_id: 'v_pub_url~1' })).toBe('v_pub_url~1');
    expect(publishIdOf({ publish_id: 'p_2' })).toBe('p_2');
    expect(publishIdOf({})).toBe('');
  });

  it('reads publish status', () => {
    expect(readPublishStatus({ status: 'PUBLISH_COMPLETE', post_ids: ['7300000000000000001'] })).toMatchObject({
      done: true,
      failed: false,
      postId: '7300000000000000001',
    });
    expect(readPublishStatus({ status: 'FAILED', reason: 'file_format_check_failed' })).toMatchObject({
      done: false,
      failed: true,
      reason: 'file_format_check_failed',
    });
    expect(readPublishStatus({ status: 'PROCESSING_DOWNLOAD' })).toMatchObject({ done: false, failed: false });
    expect(readPublishStatus({})).toMatchObject({ done: false, failed: false });
  });
});

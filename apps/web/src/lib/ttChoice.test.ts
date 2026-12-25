import { describe, expect, it } from 'vitest';
import type { TikTokChoice } from '@/components/TikTokOptions';
import { tiktokChoiceProblem, tiktokTargetOptions } from './ttChoice';

const none: TikTokChoice = {
  privacy: '', allowComment: false, allowDuet: false, allowStitch: false, commercial: false, brandOrganic: false, brandContent: false,
};
const pub = { ...none, privacy: 'PUBLIC_TO_EVERYONE' };

describe('TikTok post choices', () => {
  it('needs an audience, a kind of promotion, and public branded content', () => {
    expect(tiktokChoiceProblem(none)).toBe('cpTtAudienceErr');
    expect(tiktokChoiceProblem(pub)).toBeNull();
    expect(tiktokChoiceProblem({ ...pub, commercial: true })).toBe('ttErrBrand');
    expect(tiktokChoiceProblem({ ...pub, commercial: true, brandOrganic: true })).toBeNull();
    expect(tiktokChoiceProblem({ ...pub, privacy: 'SELF_ONLY', commercial: true, brandContent: true })).toBe('ttBrandedNoPrivate');
  });

  it('sends a shop video as public with its link, whatever was chosen before', () => {
    const product = { id: '1729', title: 'Mug', image: '', shop: '', min: '', max: '', currency: '', problem: null };
    const shop = { ...none, privacy: 'SELF_ONLY', commercial: true, shop: { channelId: 'c1', product, linkTitle: ' Blue mug ' } };
    expect(tiktokChoiceProblem(shop)).toBeNull();
    expect(tiktokTargetOptions({ ...shop, privacy: '' }, ['tiktok_business'])).toEqual({
      tiktok_business: { ttPrivacy: 'PUBLIC_TO_EVERYONE', ttShop: { channelId: 'c1', productId: '1729', linkTitle: 'Blue mug' } },
    });
  });

  it('writes the options for the picked TikTok channels only', () => {
    expect(tiktokTargetOptions(none, ['tiktok'])).toEqual({});
    expect(tiktokTargetOptions({ ...pub, allowComment: true }, ['threads', 'tiktok_business'])).toEqual({
      tiktok_business: {
        ttPrivacy: 'PUBLIC_TO_EVERYONE', ttDisableComment: false, ttDisableDuet: true, ttDisableStitch: true,
        ttBrandOrganic: false, ttBrandContent: false,
      },
    });
  });
});

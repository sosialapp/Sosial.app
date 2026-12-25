import type { TikTokChoice } from '@/components/TikTokOptions';

/** TikTok's two connections share one set of post choices. */
export const isTikTokProvider = (p: string): boolean => p === 'tiktok' || p === 'tiktok_business';

/**
 * Message key for a choice TikTok's guidelines don't allow, or null when it
 * can be posted. The audience is never preselected, a promotion must say which
 * kind, and branded content can't be private.
 */
export function tiktokChoiceProblem(c: TikTokChoice): string | null {
  // Shop videos are always public and carry none of these choices.
  if (c.shop) return null;
  if (!c.privacy) return 'cpTtAudienceErr';
  if (c.commercial && !c.brandOrganic && !c.brandContent) return 'ttErrBrand';
  if (c.brandContent && c.privacy === 'SELF_ONLY') return 'ttBrandedNoPrivate';
  return null;
}

/** The choices as post_targets options, for whichever TikTok channels are picked. */
export function tiktokTargetOptions(c: TikTokChoice, providers: string[]): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  if (!c.privacy && !c.shop) return out;
  for (const p of providers.filter(isTikTokProvider)) {
    if (c.shop) {
      // Read by the worker's tiktokShopPublish.ts.
      out[p] = {
        ttPrivacy: 'PUBLIC_TO_EVERYONE',
        ttShop: { channelId: c.shop.channelId, productId: c.shop.product.id, linkTitle: c.shop.linkTitle.trim() },
      };
      continue;
    }
    out[p] = {
      ttPrivacy: c.privacy,
      ttDisableComment: !c.allowComment,
      ttDisableDuet: !c.allowDuet,
      ttDisableStitch: !c.allowStitch,
      ttBrandOrganic: c.brandOrganic,
      ttBrandContent: c.brandContent,
    };
  }
  return out;
}

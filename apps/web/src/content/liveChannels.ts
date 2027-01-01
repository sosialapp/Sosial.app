import type { BrandProvider } from '@/components/BrandIcon';

/**
 * Every channel people can connect today, in the order the logo rows show them
 * (home page and pricing). channelCount.test.ts fails when one is missing.
 */
export const LIVE_CHANNEL_LOGOS: BrandProvider[] = [
  'instagram', 'tiktok', 'x', 'facebook', 'threads', 'youtube',
  'pinterest', 'linkedin', 'bluesky', 'mastodon', 'telegram', 'discord',
  'substack', 'wordpress', 'devto', 'hashnode', 'ghost', 'vk',
];

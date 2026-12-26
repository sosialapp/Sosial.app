import { BRAND_PATHS, type BrandProvider } from '@/components/BrandIcon';
import { TOOL_PATHS } from '@/components/site/toolPaths';

/** A one-colour mark: path data, its viewBox size (and offset), and its fill rule. */
export type HiveLogo = { d: string; w: number; h: number; x?: number; y?: number; rule?: 'evenodd' };

/** The big networks: they show up three times as often as anything else. */
const MAIN: BrandProvider[] = ['facebook', 'instagram', 'tiktok', 'x', 'youtube', 'linkedin', 'threads', 'pinterest'];
/** The rest of the channels Sosial posts to (no Reddit: Sosial doesn't post there). */
const MORE: BrandProvider[] = ['bluesky', 'mastodon', 'telegram', 'discord', 'substack', 'wordpress', 'vk'];

/**
 * Every mark the honeycombs carry, once each: the social channels Sosial
 * posts to, then the integrations and AI tools it connects with.
 */
export const HIVE_LOGOS: HiveLogo[] = [
  ...[...MAIN, ...MORE].map((p) => ({ d: BRAND_PATHS[p], w: 24, h: 24 })),
  ...TOOL_PATHS,
];

/** Indexes into HIVE_LOGOS, weighted: each big network three times, everything else once. */
export const HIVE_PICKS: number[] = HIVE_LOGOS.flatMap((_, i) => (i < MAIN.length ? [i, i, i] : [i]));

/** The same weighting as a list of marks, for canvases that pick at random from a list (HeroGrid). */
export const HIVE_LOGOS_WEIGHTED: HiveLogo[] = HIVE_PICKS.map((i) => HIVE_LOGOS[i]);

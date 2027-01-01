import type { ProviderKey, PostStatus, TargetStatus } from './types';

export interface ProviderInfo {
  label: string;
  /** Brand colour, matches the mobile app so both surfaces read the same. */
  color: string;
  /** Two-letter fallback mark (used in dense table rows). */
  glyph: string;
  /** Real per-post character limit for the feed caption. */
  limit: number;
  /** What the channel is best at, drives the composer's channel hints. */
  kind: 'social' | 'video' | 'professional' | 'visual';
  /** Inbox and analytics only: never offered as a publishing destination. */
  inboxOnly?: boolean;
}

export const PROVIDER_META: Record<ProviderKey, ProviderInfo> = {
  instagram: { label: 'Instagram', color: '#E1306C', glyph: 'IG', limit: 2200, kind: 'visual' },
  tiktok: { label: 'TikTok', color: '#111111', glyph: 'TT', limit: 2200, kind: 'video' },
  tiktok_business: { label: 'TikTok Business', color: '#111111', glyph: 'TB', limit: 2200, kind: 'video' },
  x: { label: 'X', color: '#000000', glyph: 'X', limit: 280, kind: 'social' },
  facebook: { label: 'Facebook', color: '#1877F2', glyph: 'f', limit: 63206, kind: 'social' },
  youtube: { label: 'YouTube', color: '#FF0000', glyph: 'YT', limit: 5000, kind: 'video' },
  threads: { label: 'Threads', color: '#000000', glyph: 'TH', limit: 500, kind: 'social' },
  linkedin: { label: 'LinkedIn', color: '#0A66C2', glyph: 'in', limit: 3000, kind: 'professional' },
  bluesky: { label: 'Bluesky', color: '#0285FF', glyph: 'BS', limit: 300, kind: 'social' },
  mastodon: { label: 'Mastodon', color: '#6364FF', glyph: 'M', limit: 500, kind: 'social' },
  pinterest: { label: 'Pinterest', color: '#E60023', glyph: 'P', limit: 800, kind: 'visual' },
  telegram: { label: 'Telegram', color: '#229ED9', glyph: 'TG', limit: 1024, kind: 'social' },
  discord: { label: 'Discord', color: '#5865F2', glyph: 'DC', limit: 2000, kind: 'social' },
  wordpress: { label: 'WordPress', color: '#21759B', glyph: 'WP', limit: 100000, kind: 'professional' },
  devto: { label: 'Dev.to', color: '#0A0A0A', glyph: 'DEV', limit: 100000, kind: 'professional' },
  hashnode: { label: 'Hashnode', color: '#2962FF', glyph: 'HN', limit: 100000, kind: 'professional' },
  ghost: { label: 'Ghost', color: '#15171A', glyph: 'GH', limit: 100000, kind: 'professional' },
  vk: { label: 'VK', color: '#0077FF', glyph: 'VK', limit: 16384, kind: 'social' },
  gmb: { label: 'Google Business', color: '#4285F4', glyph: 'G', limit: 1500, kind: 'professional' },
  // Notes only, posted by the person with one tap (lib/substack.ts).
  substack: { label: 'Substack', color: '#FF6719', glyph: 'SS', limit: 5000, kind: 'social' },
  whatsapp: { label: 'WhatsApp', color: '#25D366', glyph: 'WA', limit: 4096, kind: 'social', inboxOnly: true },
};

/** Not a network: people from a link page in the CRM (p380). */
const LINK_PAGE: ProviderInfo = { label: 'Link page', color: '#8A5A00', glyph: 'LP', limit: 2200, kind: 'social', inboxOnly: true };

/** Not a network either: people from a connected shop (p381). */
const SHOP: ProviderInfo = { ...LINK_PAGE, label: 'Your shop', color: '#7F54B3', glyph: 'SH' };

export function providerMeta(p: string): ProviderInfo {
  if (p === 'link') return LINK_PAGE;
  if (p === 'shop') return SHOP;
  return (
    PROVIDER_META[p as ProviderKey] ?? {
      label: p,
      color: '#78716C',
      glyph: p.slice(0, 2).toUpperCase(),
      limit: 2200,
      kind: 'social',
    }
  );
}

/** Every channel Sosial publishes to, in marketing order. */
export const ALL_PROVIDERS = (Object.keys(PROVIDER_META) as ProviderKey[]).filter(
  (p) => !PROVIDER_META[p].inboxOnly,
);

/** True when a provider can be selected as a post destination. */
export function isPublishableProvider(provider: string): boolean {
  return !PROVIDER_META[provider as ProviderKey]?.inboxOnly;
}

/**
 * Per-channel post formats (mobile parity, managed.ts POST_TYPE_OPTIONS).
 * Channels with more than one option get a picker in the composer; the choice
 * lands in post_targets.format and the worker picks the publisher from it.
 */
export const POST_TYPE_OPTIONS: Partial<Record<ProviderKey, { id: string; label: string }[]>> = {
  facebook: [
    { id: 'post', label: 'Post' },
    { id: 'reel', label: 'Reel' },
    { id: 'story', label: 'Story' },
    { id: 'post+story', label: 'Post + Story' },
    { id: 'reel+story', label: 'Reel + Story' },
  ],
  instagram: [
    { id: 'post', label: 'Post' },
    { id: 'reel', label: 'Reel' },
    { id: 'story', label: 'Story' },
    { id: 'post+story', label: 'Post + Story' },
    { id: 'reel+story', label: 'Reel + Story' },
  ],
  threads: [
    { id: 'post', label: 'Post' },
    { id: 'ghost', label: 'Ghost post' },
  ],
  tiktok: [
    { id: 'video', label: 'Video' },
    { id: 'photo', label: 'Photo' },
  ],
  tiktok_business: [
    { id: 'video', label: 'Video' },
    { id: 'photo', label: 'Photo' },
  ],
  youtube: [
    { id: 'video', label: 'Video' },
    { id: 'short', label: 'Short' },
  ],
};

export function postTypeOptions(p: string): { id: string; label: string }[] {
  return (POST_TYPE_OPTIONS as Record<string, { id: string; label: string }[]>)[p] ?? [{ id: 'post', label: 'Post' }];
}

/**
 * Facebook and Instagram can send a post and a story at once. The combined
 * choice is a normal option in the same segmented control ("post+story"), and
 * post_targets.format keeps the feed half while options.formats carries both.
 */
export const MULTI_FORMAT_PROVIDERS: string[] = ['facebook', 'instagram'];

export const isMultiFormat = (p: string): boolean => MULTI_FORMAT_PROVIDERS.includes(p);

/** "post+story" -> ["post", "story"]; unknown pieces are dropped. */
export function formatList(v: string | null | undefined, provider?: string): string[] {
  const allowed = provider ? postTypeOptions(provider).map((o) => o.id) : null;
  const parts = String(v ?? '')
    .split('+')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const seen = [...new Set(parts)].filter((p) => !allowed || allowed.includes(p));
  return seen.length ? seen : [];
}

/**
 * TikTok audience labels (privacy_level values the Content Posting API takes,
 * same map as the mobile app's TT_PRIVACY_LABELS). TikTok refuses to publish
 * without one of the creator's OWN levels, so the composer shows a picker
 * fed by the account's saved options, never a hardcoded guess.
 */
export const TT_PRIVACY_LABELS: Record<string, string> = {
  PUBLIC_TO_EVERYONE: 'Public',
  MUTUAL_FOLLOW_FRIENDS: 'Mutual friends',
  FOLLOWER_OF_CREATOR: 'Followers',
  SELF_ONLY: 'Only me',
};

/**
 * The audience menu for a set of TikTok channels: the levels saved at connect
 * time (channel metadata.ttPrivacyOptions), intersected when several accounts
 * are in the mix. Channels connected before that was stored (or an unknown
 * menu) fall back to the standard set — a wrong guess surfaces as TikTok's
 * "privacy setting isn't allowed" error on the target.
 */
export function ttPrivacyOptionsFor(
  channels: { provider: string; metadata?: Record<string, unknown> | null }[],
): string[] {
  const tt = channels.filter((c) => c.provider === 'tiktok');
  if (!tt.length) return [];
  const stored = tt
    .map(
      (c) =>
        ((c.metadata ?? null) as { ttPrivacyOptions?: unknown } | null)?.ttPrivacyOptions,
    )
    .filter((o): o is string[] => Array.isArray(o) && o.length > 0 && o.every((x) => typeof x === 'string'));
  if (stored.length === tt.length) {
    return stored.reduce((a, b) => a.filter((o) => b.includes(o)));
  }
  return Object.keys(TT_PRIVACY_LABELS);
}

export const POST_STATUS_META: Record<PostStatus, { label: string; className: string }> = {
  draft: { label: 'Draft', className: 'bg-surface text-soft' },
  approval: { label: 'Needs approval', className: 'bg-accent-soft text-accent-ink' },
  queued: { label: 'Queued', className: 'bg-accent-soft text-accent-ink' },
  publishing: { label: 'Publishing', className: 'bg-accent-soft text-accent-ink' },
  sent: { label: 'Sent', className: 'bg-[#EDF3EC] text-[#346538] dark:bg-[#1c2b21] dark:text-[#8fd0a0]' },
  partial: { label: 'Partially sent', className: 'bg-accent-soft text-accent-ink' },
  failed: { label: 'Failed', className: 'bg-[#FDEBEC] text-[#9F2F2D] dark:bg-[#2c1b1b] dark:text-[#f2a8a8]' },
};

export const TARGET_STATUS_META: Record<TargetStatus, { label: string; className: string }> = {
  pending: { label: 'Draft', className: 'bg-surface text-soft' },
  needs_approval: { label: 'Approval', className: 'bg-accent-soft text-accent-ink' },
  queued: { label: 'Queued', className: 'bg-accent-soft text-accent-ink' },
  publishing: { label: 'Publishing', className: 'bg-accent-soft text-accent-ink' },
  ready: { label: 'Ready to post', className: 'bg-accent text-on-accent' },
  sent: { label: 'Sent', className: 'bg-[#EDF3EC] text-[#346538] dark:bg-[#1c2b21] dark:text-[#8fd0a0]' },
  failed: { label: 'Failed', className: 'bg-[#FDEBEC] text-[#9F2F2D] dark:bg-[#2c1b1b] dark:text-[#f2a8a8]' },
  skipped: { label: 'Skipped', className: 'bg-surface text-muted' },
};

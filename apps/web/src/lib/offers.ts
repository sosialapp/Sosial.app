/**
 * "What Sosial offers": the one-time welcome card a new account sees before
 * its first quick tour, on web and in the app.
 *
 * Shared source: apps/web/src/lib/offers.ts is the original and
 * src/utils/offers.ts (mobile) is a byte-identical copy, because the web
 * image builds from apps/web alone and Metro does not reach into apps/web.
 * src/utils/offers.test.ts fails when the two differ, and checks every
 * channel list below against the code that really does the work:
 *
 * - POST: the composer's CAPABILITIES (apps/web/src/lib/compat.ts), minus
 *   Google Business, which is not connectable yet
 * - COMMENTS: the worker's comment sync (apps/worker/src/sync.ts) and the
 *   comment reply surface (CommentsFeed REPLY_PROVIDERS)
 * - MESSAGES: MessagesInbox DM_PROVIDERS and the inbox-send edge function
 * - AUTO_REPLY: lib/autoReply.ts COMMENT_PROVIDERS and MESSAGE_PROVIDERS
 * - ANALYTICS: the landing page channel table (worker statsFor())
 *
 * Pure data, no imports: both apps draw it with their own logo components.
 * Copy rule: short, plain, never an em dash.
 */

export type OfferChannel =
  | 'instagram'
  | 'tiktok'
  | 'x'
  | 'facebook'
  | 'threads'
  | 'youtube'
  | 'pinterest'
  | 'bluesky'
  | 'mastodon'
  | 'telegram'
  | 'discord'
  | 'wordpress'
  | 'devto'
  | 'hashnode'
  | 'ghost'
  | 'vk'
  | 'linkedin';

/** Every channel Sosial publishes to, in the landing table's order. */
export const POST_CHANNELS: readonly OfferChannel[] = [
  'instagram',
  'tiktok',
  'x',
  'facebook',
  'threads',
  'youtube',
  'pinterest',
  'bluesky',
  'mastodon',
  'telegram',
  'discord',
  'wordpress',
  'devto',
  'hashnode',
  'ghost',
  'vk',
  'linkedin',
];

/** Comments are synced into the inbox and can be answered from it. */
export const COMMENT_CHANNELS: readonly OfferChannel[] = ['instagram', 'facebook', 'threads', 'youtube', 'bluesky', 'mastodon', 'linkedin'];

/** Direct messages are read and sent from the inbox. */
export const MESSAGE_CHANNELS: readonly OfferChannel[] = ['instagram', 'facebook', 'bluesky', 'mastodon'];

/** Auto-reply rules run on comments and messages (four channels). */
export const AUTO_REPLY_CHANNELS: readonly OfferChannel[] = COMMENT_CHANNELS;

/** Post stats come back from these. */
export const ANALYTICS_CHANNELS: readonly OfferChannel[] = [
  'instagram',
  'tiktok',
  'x',
  'facebook',
  'threads',
  'youtube',
  'pinterest',
  'bluesky',
  'mastodon',
  'linkedin',
];

export interface Offer {
  id: string;
  title: string;
  /** One short line, for rows whose logos don't say it all. */
  note?: string;
  /** Platforms that support it; empty for features that are not per channel. */
  channels: readonly OfferChannel[];
  /** Highlighted tag at the end of the row, e.g. "Free". */
  tag?: string;
}

export const OFFERS: readonly Offer[] = [
  { id: 'post', title: 'Post and schedule', channels: POST_CHANNELS },
  { id: 'read-comments', title: 'Read comments', channels: COMMENT_CHANNELS },
  { id: 'reply-comments', title: 'Reply to comments', channels: COMMENT_CHANNELS },
  { id: 'read-messages', title: 'Read messages', channels: MESSAGE_CHANNELS },
  { id: 'reply-messages', title: 'Reply to messages', channels: MESSAGE_CHANNELS },
  { id: 'auto-replies', title: 'Auto replies', note: 'Trigger words answer comments and DMs for you.', channels: AUTO_REPLY_CHANNELS },
  { id: 'analytics', title: 'Analytics', channels: ANALYTICS_CHANNELS },
  { id: 'ai-writer', title: 'AI writer', note: 'Turn a rough idea into a post for each channel.', channels: [] },
  { id: 'agents', title: 'AI agents', note: 'Claude, ChatGPT and more can post and reply through MCP.', channels: [] },
  { id: 'content-bank', title: 'Content bank', note: 'Your notes, links and brand facts for the AI to write from.', channels: [] },
  { id: 'screenshot-posts', title: 'Screenshot posts', note: 'Write in Threads, X, Instagram or Facebook style and post it as an image.', channels: [] },
  { id: 'profile-link', title: 'Profile link', note: 'Links, socials and a shop on one page.', channels: [], tag: 'Free' },
];

export const OFFERS_COPY = {
  eyebrow: 'Welcome to Sosial',
  title: 'What Sosial offers',
  sub: 'Here is what you can do, and on which platforms.',
  cta: 'Show me around',
} as const;

/** Accounts younger than this count as new sign-ups for the welcome card. */
export const OFFERS_NEW_ACCOUNT_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * True for an account created within the last week. Older accounts never see
 * the card, even on a device where they have not done the tour yet.
 */
export function isNewAccount(createdAt: string | null | undefined, now: number = Date.now()): boolean {
  if (!createdAt) return false;
  const t = Date.parse(createdAt);
  return Number.isFinite(t) && now - t >= 0 && now - t < OFFERS_NEW_ACCOUNT_MS;
}

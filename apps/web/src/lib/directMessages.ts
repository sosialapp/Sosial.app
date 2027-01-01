import { X_INBOX } from '@/lib/xInbox';

/**
 * DM the commenter and start a new DM (p251): which networks allow what,
 * and the plain words for every refusal. Mirrors request_private_reply /
 * request_start_conversation in SQL and the worker adapters.
 */

/** Networks where Sosial can DM the person who wrote a comment. */
export const DM_COMMENTER_PROVIDERS = new Set([
  'facebook', 'instagram', 'bluesky', 'mastodon', 'telegram', 'vk', ...(X_INBOX ? ['x'] : []),
]);

/** Networks where Sosial can start a brand-new DM by handle. */
export const START_DM_PROVIDERS = new Set(['bluesky', 'mastodon', 'telegram', 'vk', ...(X_INBOX ? ['x'] : [])]);

/** Meta allows one private reply per comment, within 7 days of it. */
export const ONE_PRIVATE_REPLY = new Set(['facebook', 'instagram']);
export const PRIVATE_REPLY_DAYS = 7;

/** Why a network can't start a DM (shown instead of the form). */
export const NO_START_DM: Record<string, string> = {
  facebook: 'Facebook only lets a Page message people who wrote to it first. Message a commenter from the Comments tab instead.',
  instagram: 'Instagram only lets a business message people who wrote to it first. Message a commenter from the Comments tab instead.',
  threads: 'Threads has no direct messages API.',
  youtube: 'YouTube has no direct messages.',
  linkedin: 'LinkedIn only offers messaging to approved partners.',
  tiktok: 'TikTok has no direct messages API.',
  tiktok_business: 'TikTok only lets you reply after the person messages you first.',
  pinterest: 'Pinterest has no direct messages API.',
  x: 'X messages are not available in Sosial yet.',
  whatsapp: 'WhatsApp only lets a business answer people who wrote to it first.',
};

/** What to write in the "To" field, per network. */
export const RECIPIENT_HINT: Record<string, string> = {
  bluesky: 'alice.bsky.social',
  mastodon: '@alice@mastodon.social',
  telegram: 'Their numeric Telegram id (they must have started your bot)',
  vk: 'vk.com/durov or durov',
  x: '@alice',
};

/** RPC exception codes → plain sentences. */
export function dmErrorText(message: string | null | undefined): string {
  const m = String(message ?? '');
  const limited = m.match(/rate_limited:\s*([^\n]+)/i);
  if (limited) return limited[1].trim();
  if (/paid_only/.test(m)) return 'Direct messages are available on paid plans. Upgrade to send them.';
  if (/not_member/.test(m)) return 'You are not a member of this team.';
  if (/invalid_message/.test(m)) return 'Write a message between 1 and 2000 characters.';
  if (/invalid_recipient/.test(m)) return 'Write who the message is for.';
  if (/own_comment/.test(m)) return 'That comment is your own.';
  if (/already_sent/.test(m)) return 'This person already got a private reply to this comment. The network allows one.';
  if (/unsupported/.test(m)) return 'This network does not let Sosial send that message.';
  if (/channel_not_connected/.test(m)) return 'That channel is disconnected. Reconnect it in Connect.';
  if (/not_found/.test(m)) return 'It is gone. Refresh and try again.';
  return m || 'Could not send the message.';
}

/** Where a private reply to this comment stands. */
export type PrivateReplyState = 'none' | 'sending' | 'sent' | 'failed';

export function privateReplyState(c: {
  private_reply_requested_at?: string | null;
  private_reply_at?: string | null;
  private_reply_error?: string | null;
}): PrivateReplyState {
  const asked = c.private_reply_requested_at ? Date.parse(c.private_reply_requested_at) : 0;
  const sent = c.private_reply_at ? Date.parse(c.private_reply_at) : 0;
  if (c.private_reply_error) return 'failed';
  if (asked && asked > sent) return 'sending';
  if (sent) return 'sent';
  return 'none';
}

/** Too old for a Meta private reply? */
export function privateReplyExpired(platform: string, createdAt: string, now = Date.now()): boolean {
  if (!ONE_PRIVATE_REPLY.has(platform)) return false;
  return now - Date.parse(createdAt) > PRIVATE_REPLY_DAYS * 86_400_000;
}

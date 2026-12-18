/**
 * How much an API key / AI connection (MCP) may do on its own (p257).
 *
 *   auto     posts, schedules, edits, replies and DMs go out directly
 *   approve  new posts wait in Sosial's Approvals queue; other public actions
 *            (schedule, edit, reply, DM) need an Approve tap in Sosial
 *   draft    only drafts; nothing public goes out
 *
 * Permanent deletes always take the confirmation_token round-trip.
 */
export type PostingMode = 'auto' | 'approve' | 'draft';

export const POSTING_MODES: PostingMode[] = ['auto', 'approve', 'draft'];

export function parsePostingMode(v: unknown): PostingMode {
  return v === 'approve' || v === 'draft' ? v : 'auto';
}

export const POSTING_MODE_INFO: Record<PostingMode, { label: string; short: string; body: string }> = {
  auto: {
    label: 'Auto',
    short: 'Posts on its own',
    body: 'The AI posts, schedules, edits, replies and sends DMs right away. Nothing to approve.',
  },
  approve: {
    label: 'Approve first',
    short: 'You approve in Sosial',
    body: 'New posts wait in Approvals until you approve them. Replies, DMs and schedule changes need one tap in Sosial.',
  },
  draft: {
    label: 'Drafts only',
    short: 'You post yourself',
    body: 'The AI only writes drafts. You review and publish them yourself.',
  },
};

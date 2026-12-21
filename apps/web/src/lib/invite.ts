/** Team invite helpers (pure, safe to unit-test in node). */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Remembers a clicked invite while the visitor signs up or signs in, so every
 *  way in (password reset, a second tab, a lost ?next=) still ends in the team. */
export const INVITE_COOKIE = 'sosial_invite';

export function isInviteToken(v: string | null | undefined): v is string {
  return !!v && UUID.test(v);
}

/** The token in /invite/<token>, or null for any other path. */
export function inviteTokenFromPath(path: string): string | null {
  const m = /^\/invite\/([^/]+)\/?$/.exec(path);
  return m && isInviteToken(m[1]) ? m[1] : null;
}

export type InviteErrorCode = 'email' | 'expired' | 'used' | 'full' | 'missing' | 'failed';

/** accept_invite's message as a code for /invite/<token>?err=. */
export function inviteErrorCode(message: string | null | undefined): InviteErrorCode {
  const m = String(message ?? '');
  if (/different email/i.test(m)) return 'email';
  if (/expired/i.test(m)) return 'expired';
  if (/already accepted/i.test(m)) return 'used';
  if (/SEAT_LIMIT/i.test(m)) return 'full';
  if (/not found/i.test(m)) return 'missing';
  return 'failed';
}

/** What the invitee reads. Never the raw database message. */
export const INVITE_ERROR_TEXT: Record<InviteErrorCode, string> = {
  email: 'This invite was sent to a different email address.',
  expired: 'This invite has expired. Ask your teammate to send a new one.',
  used: 'This invite was already used. Ask your teammate to send a new one.',
  full: 'This team has no free seats. Ask the team owner to make room, then open the invite again.',
  missing: 'This invite was cancelled or the link is incomplete. Ask your teammate to send a new one.',
  failed: 'Something went wrong on our side. Please try again in a moment.',
};

import { describe, expect, it } from 'vitest';
import { INVITE_ERROR_TEXT, inviteErrorCode, inviteTokenFromPath } from './invite';

const T = '34a313cf-d4fd-4c21-802a-42408112f680';

describe('team invites', () => {
  it('reads the token only from an invite path', () => {
    expect(inviteTokenFromPath(`/invite/${T}`)).toBe(T);
    expect(inviteTokenFromPath(`/invite/${T}/`)).toBe(T);
    expect(inviteTokenFromPath('/invite/nope')).toBeNull();
    expect(inviteTokenFromPath(`/api/invite/${T}`)).toBeNull();
  });

  it('maps every accept_invite message to a code', () => {
    expect(inviteErrorCode('This invite was sent to a different email address.')).toBe('email');
    expect(inviteErrorCode('Invite expired.')).toBe('expired');
    expect(inviteErrorCode('Invite already accepted.')).toBe('used');
    expect(inviteErrorCode('SEAT_LIMIT: Your plan includes 1 team member.')).toBe('full');
    expect(inviteErrorCode('Invite not found.')).toBe('missing');
  });

  it('never shows a raw database error', () => {
    const code = inviteErrorCode('record "new" has no field "user_id"');
    expect(code).toBe('failed');
    expect(INVITE_ERROR_TEXT[code]).not.toMatch(/record|field/);
  });
});

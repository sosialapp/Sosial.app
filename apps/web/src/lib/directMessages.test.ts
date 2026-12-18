import { describe, expect, it } from 'vitest';
import { dmErrorText, privateReplyExpired, privateReplyState } from './directMessages';

describe('direct messages helpers', () => {
  it('reads the private reply state', () => {
    expect(privateReplyState({})).toBe('none');
    expect(privateReplyState({ private_reply_requested_at: '2026-12-14T10:00:00Z' })).toBe('sending');
    expect(privateReplyState({ private_reply_requested_at: '2026-12-14T10:00:00Z', private_reply_at: '2026-12-14T10:00:05Z' })).toBe('sent');
    expect(privateReplyState({ private_reply_requested_at: '2026-12-14T10:00:00Z', private_reply_error: 'no' })).toBe('failed');
    // Asked again after an earlier DM went out (Bluesky, Mastodon allow more than one).
    expect(privateReplyState({ private_reply_requested_at: '2026-12-14T11:00:00Z', private_reply_at: '2026-12-14T10:00:05Z' })).toBe('sending');
  });

  it('applies the 7 day Meta window only to Facebook and Instagram', () => {
    const now = Date.parse('2026-12-14T00:00:00Z');
    expect(privateReplyExpired('instagram', '2026-12-01T00:00:00Z', now)).toBe(true);
    expect(privateReplyExpired('instagram', '2026-12-10T00:00:00Z', now)).toBe(false);
    expect(privateReplyExpired('bluesky', '2026-01-01T00:00:00Z', now)).toBe(false);
  });

  it('turns RPC codes into sentences', () => {
    expect(dmErrorText('ERROR: paid_only')).toMatch(/paid plans/);
    expect(dmErrorText('already_sent')).toMatch(/allows one/);
    expect(dmErrorText('')).toBe('Could not send the message.');
  });
});

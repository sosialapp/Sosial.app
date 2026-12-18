import { describe, expect, it } from 'vitest';
import { readTryReply } from './tryIt';

const opts = { known: 'Fees are RM300 a month. social.example.com/@school', isPublic: true, limit: 500, bannedWords: ['cheap'] };

describe('readTryReply', () => {
  it('passes a reply that only uses known facts', () => {
    expect(readTryReply({ action: 'reply', reply: 'It is RM300 a month \u2014 see you!', intent: 'buying' }, opts)).toEqual({
      action: 'reply', reply: 'It is RM300 a month, see you!', reason: '', intent: 'buying',
    });
  });

  it('turns unknown prices, public links and banned words into a handover', () => {
    expect(readTryReply({ action: 'reply', reply: 'Only RM250 today', intent: 'buying' }, opts)?.action).toBe('handover');
    expect(readTryReply({ action: 'reply', reply: 'See https://social.example.com/@school', intent: 'question' }, opts)?.action).toBe('handover');
    expect(readTryReply({ action: 'reply', reply: 'We are not cheap!', intent: 'other' }, opts)).toMatchObject({ action: 'handover', reason: expect.stringContaining('cheap') });
    expect(readTryReply({ action: 'reply', reply: 'x'.repeat(501), intent: 'other' }, opts)?.action).toBe('handover');
  });

  it('keeps handovers and skips, and rejects nonsense', () => {
    expect(readTryReply({ action: 'handover', reason: 'Refund', intent: 'complaint' }, opts)).toMatchObject({ action: 'handover', reason: 'Refund' });
    expect(readTryReply({ action: 'shout' }, opts)).toBeNull();
    expect(readTryReply(null, opts)).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import { buttonsFor, canUndo, friendlyError, sortFeed, statusLine, type ZapActionRow } from './feed';

const NOW = Date.parse('2026-12-18T12:00:00Z');
const row = (o: Partial<ZapActionRow>): ZapActionRow => ({
  id: 'a', workspace_id: 'w', skill: 'conversations', kind: 'reply', channel_id: 'c', status: 'proposed', payload: { text: 'Hi' },
  result: null, reason: null, intent: 'question', auto: false, target_kind: 'comment', target_id: 't',
  created_at: '2026-12-18T11:00:00Z', decided_at: null, done_at: null, undone_at: null, plan_day: null, ...o,
});

describe('buttons', () => {
  it('waiting rows get approve, edit and dismiss; handovers need words', () => {
    expect(buttonsFor(row({}), NOW)).toEqual(['approve', 'edit', 'dismiss']);
    expect(buttonsFor(row({ kind: 'handover' }), NOW)).toEqual(['write', 'dismiss']);
    expect(buttonsFor(row({ kind: 'rule' }), NOW)).toEqual(['approve', 'dismiss']);
  });

  it('undo only while a reply waits to leave, or for a scheduled post or saved rule', () => {
    const later = new Date(NOW + 10_000).toISOString();
    const gone = new Date(NOW + 2_000).toISOString();
    expect(canUndo(row({ status: 'approved', payload: { send_at: later } }), NOW)).toBe(true);
    expect(canUndo(row({ status: 'approved', payload: { send_at: gone } }), NOW)).toBe(false);
    expect(canUndo(row({ status: 'done' }), NOW)).toBe(false);
    expect(canUndo(row({ kind: 'post', status: 'done', result: { post_id: 'p' } }), NOW)).toBe(true);
    expect(canUndo(row({ kind: 'post', status: 'done', result: {} }), NOW)).toBe(false);
    expect(canUndo(row({ kind: 'rule', status: 'done', result: { rule_id: 'r' } }), NOW)).toBe(true);
    expect(buttonsFor(row({ status: 'rejected' }), NOW)).toEqual([]);
  });
});

describe('statusLine', () => {
  it('says who did it and when it leaves', () => {
    expect(statusLine(row({ status: 'approved', payload: { send_at: new Date(NOW + 12_000).toISOString() } }), NOW)).toBe('You approved · sends in 12s');
    expect(statusLine(row({ status: 'approved', auto: true, payload: { send_at: new Date(NOW + 180_000).toISOString() } }), NOW)).toBe('Autopilot approved · sends in 3 min');
    expect(statusLine(row({ status: 'done', auto: true }), NOW)).toBe('Sent by autopilot');
    expect(statusLine(row({ status: 'failed', reason: 'Token expired' }), NOW)).toBe('Failed: Token expired');
  });
});

describe('sortFeed', () => {
  it('oldest waiting first, newest decided first, thinking hidden', () => {
    const r = sortFeed([
      row({ id: 'w2', created_at: '2026-12-18T10:00:00Z' }),
      row({ id: 'w1', created_at: '2026-12-18T09:00:00Z' }),
      row({ id: 'd1', status: 'done', decided_at: '2026-12-18T08:00:00Z' }),
      row({ id: 'd2', status: 'rejected', decided_at: '2026-12-18T11:30:00Z' }),
      row({ id: 't', status: 'thinking' }),
    ]);
    expect(r.waiting.map((x) => x.id)).toEqual(['w1', 'w2']);
    expect(r.recent.map((x) => x.id)).toEqual(['d2', 'd1']);
  });
});

describe('friendlyError', () => {
  it('shows our own messages and hides raw database errors', () => {
    expect(friendlyError('zap: This is already approved.')).toBe('This is already approved.');
    expect(friendlyError('rate_limited: Too many comment replies on this account (60 per hour). Try again in 30 seconds.')).toMatch(/^Too many/);
    expect(friendlyError('duplicate key value violates unique constraint "x"')).toBe('Something went wrong. Try again.');
  });
});

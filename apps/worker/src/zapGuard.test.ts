import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ZAP_AUTO_DELAY_MAX,
  ZAP_AUTO_DELAY_MIN,
  ZAP_CAN_ACT,
  ZAP_MAX_AGE_MINUTES,
  ZAP_PER_PERSON_DAILY,
  autoDelaySeconds,
  autonomyFor,
  bannedWordHit,
  estimateCost,
  readDecision,
  readGuardrails,
  stripDashes,
  usageFor,
  zapBlock,
  zapSendCheck,
} from './zapGuard';

const ok = {
  provider: 'instagram',
  canReply: true,
  ageMinutes: 5,
  someoneElsesThread: false,
  humanReplied: false,
  echoOfOurReply: false,
  proposalsForPersonToday: 0,
  perPersonDaily: ZAP_PER_PERSON_DAILY,
};

describe('Zap acts only through the SQL send path', () => {
  it('can act (Phase 4)', () => {
    expect(ZAP_CAN_ACT).toBe(true);
  });

  it('never writes a job, post or rule itself', () => {
    const src = readFileSync(join(__dirname, 'zap.ts'), 'utf8');
    for (const send of ['reply_comment', 'send_message', 'send_private_reply', 'start_conversation', 'job_queue', 'enqueue_auto_reply', 'post_targets', '/rest/v1/posts', 'auto_reply_rules']) {
      expect(src, send).not.toContain(send);
    }
  });
});

describe('zapSendCheck', () => {
  const base = { status: 'approved', auto: false, zapOn: true, autonomy: 'suggest' as const, targetExists: true, answered: false };

  it('sends what a person approved, even while Zap is paused', () => {
    expect(zapSendCheck(base)).toEqual({ send: true });
    expect(zapSendCheck({ ...base, zapOn: false })).toEqual({ send: true });
  });

  it('never sends an undone or dismissed action', () => {
    for (const status of ['proposed', 'rejected', 'done', 'failed', 'undone']) {
      expect(zapSendCheck({ ...base, status })).toMatchObject({ send: false, status: null });
    }
  });

  it('drops a reply to something gone or already answered', () => {
    expect(zapSendCheck({ ...base, targetExists: false })).toMatchObject({ send: false, status: 'expired' });
    expect(zapSendCheck({ ...base, answered: true })).toMatchObject({ send: false, status: 'skipped' });
    expect(zapSendCheck({ ...base, auto: true, autonomy: 'auto', answered: true })).toMatchObject({ send: false, status: 'skipped' });
  });

  it('hands autopilot back to a person when paused or switched off', () => {
    expect(zapSendCheck({ ...base, auto: true, autonomy: 'auto' })).toEqual({ send: true });
    expect(zapSendCheck({ ...base, auto: true, autonomy: 'auto', zapOn: false })).toMatchObject({ send: false, status: 'proposed' });
    expect(zapSendCheck({ ...base, auto: true, autonomy: 'approve' })).toMatchObject({ send: false, status: 'proposed' });
    expect(zapSendCheck({ ...base, auto: true, autonomy: 'off' })).toMatchObject({ send: false, status: 'proposed' });
  });
});

describe('autoDelaySeconds', () => {
  it('stays in range and is stable per seed', () => {
    const seen = new Set<number>();
    for (let i = 0; i < 500; i++) {
      const d = autoDelaySeconds(`action-${i}`);
      expect(d).toBeGreaterThanOrEqual(ZAP_AUTO_DELAY_MIN);
      expect(d).toBeLessThanOrEqual(ZAP_AUTO_DELAY_MAX);
      seen.add(d);
    }
    expect(seen.size).toBeGreaterThan(50);
    expect(autoDelaySeconds('same')).toBe(autoDelaySeconds('same'));
  });
});

describe('autonomyFor', () => {
  it('defaults to suggest, never to acting', () => {
    expect(autonomyFor({}, 'conversations', 'c1')).toBe('suggest');
    expect(autonomyFor(null, 'conversations', 'c1')).toBe('suggest');
  });
  it('reads a skill-wide value, a channel value, then the * default', () => {
    expect(autonomyFor({ conversations: 'off' }, 'conversations', 'c1')).toBe('off');
    const a = { conversations: { c1: 'auto', '*': 'approve' } };
    expect(autonomyFor(a, 'conversations', 'c1')).toBe('auto');
    expect(autonomyFor(a, 'conversations', 'c2')).toBe('approve');
    expect(autonomyFor({ conversations: { c1: 'auto' } }, 'conversations', 'c2')).toBe('suggest');
  });
  it('treats anything unrecognised as off', () => {
    expect(autonomyFor({ conversations: 'yes please' }, 'conversations', 'c1')).toBe('off');
    expect(autonomyFor({ conversations: 3 }, 'conversations', 'c1')).toBe('off');
    expect(autonomyFor({ conversations: { c1: true } }, 'conversations', 'c1')).toBe('off');
  });
});

describe('readGuardrails', () => {
  it('cleans banned words and clamps the per-person cap', () => {
    const g = readGuardrails({ banned_words: [' cheap ', '', 5, 'x'.repeat(61)], max_per_person_daily: 50 });
    expect(g.bannedWords).toEqual(['cheap']);
    expect(g.perPersonDaily).toBe(ZAP_PER_PERSON_DAILY);
    expect(readGuardrails({ max_per_person_daily: 2.9 }).perPersonDaily).toBe(2);
    expect(readGuardrails({ max_per_person_daily: 0 }).perPersonDaily).toBe(ZAP_PER_PERSON_DAILY);
    expect(readGuardrails('junk')).toEqual({ bannedWords: [], perPersonDaily: ZAP_PER_PERSON_DAILY });
  });
});

describe('zapBlock', () => {
  it('lets a fresh message through', () => {
    expect(zapBlock(ok)).toBeNull();
  });
  it('keeps off X until X credits launch', () => {
    expect(zapBlock({ ...ok, provider: 'x' })).toMatch(/X credits/);
  });
  it('blocks each unsafe case', () => {
    expect(zapBlock({ ...ok, canReply: false })).toMatch(/not possible/);
    expect(zapBlock({ ...ok, ageMinutes: ZAP_MAX_AGE_MINUTES + 1 })).toMatch(/24 hours/);
    expect(zapBlock({ ...ok, someoneElsesThread: true })).toMatch(/someone else/);
    expect(zapBlock({ ...ok, humanReplied: true })).toMatch(/teammate/);
    expect(zapBlock({ ...ok, echoOfOurReply: true })).toMatch(/loop guard/);
    expect(zapBlock({ ...ok, proposalsForPersonToday: 3, perPersonDaily: 3 })).toMatch(/this person/);
  });
});

describe('readDecision', () => {
  it('accepts a clean reply', () => {
    const r = readDecision({ action: 'reply', reply: 'Hi! We open at 9.', intent: 'question', reason: 'Hours' }, 280, []);
    expect(r).toEqual({ ok: true, decision: { action: 'reply', reply: 'Hi! We open at 9.', intent: 'question', reason: 'Hours' } });
  });
  it('refuses anything outside the menu', () => {
    expect(readDecision({ action: 'send_dm', reply: 'x' }, 280, []).ok).toBe(false);
    expect(readDecision(null, 280, []).ok).toBe(false);
    expect(readDecision('reply', 280, []).ok).toBe(false);
  });
  it('turns a risky reply into a handover', () => {
    const empty = readDecision({ action: 'reply', reply: '  ' }, 280, []);
    expect(empty.ok && empty.decision.action).toBe('handover');
    const long = readDecision({ action: 'reply', reply: 'a'.repeat(281) }, 280, []);
    expect(long.ok && long.decision.action).toBe('handover');
    const banned = readDecision({ action: 'reply', reply: 'Our price is cheap today' }, 280, ['cheap']);
    expect(banned.ok && banned.decision).toMatchObject({ action: 'handover', reply: '' });
  });
  it('keeps handover and skip with no reply text, and unknown intents as other', () => {
    const h = readDecision({ action: 'handover', reply: 'should be dropped', intent: 'angry' }, 280, []);
    expect(h).toEqual({ ok: true, decision: { action: 'handover', reply: '', reason: 'Needs a person.', intent: 'other' } });
    const s = readDecision({ action: 'skip', intent: 'spam' }, 280, []);
    expect(s.ok && s.decision).toMatchObject({ action: 'skip', intent: 'spam', reason: 'Spam.' });
  });
  it('removes em and en dashes', () => {
    const r = readDecision({ action: 'reply', reply: 'Yes — we deliver – daily' }, 280, []);
    expect(r.ok && r.decision.reply).toBe('Yes, we deliver, daily');
    expect(stripDashes('a—b')).toBe('a, b');
  });
});

describe('bannedWordHit', () => {
  it('matches whole words only', () => {
    expect(bannedWordHit('That is cheap', ['cheap'])).toBe('cheap');
    expect(bannedWordHit('cheaply made', ['cheap'])).toBeNull();
    expect(bannedWordHit('anything', [])).toBeNull();
  });
});

describe('usageFor', () => {
  const now = new Date('2026-12-15T10:00:00Z');
  it('counts every comment reply once', () => {
    expect(usageFor({ kind: 'comment', id: 'c9', conversationId: null }, now)).toEqual({ kind: 'reply', requestId: 'zap:reply:c9' });
  });
  it('counts a DM conversation once a month', () => {
    const a = usageFor({ kind: 'message', id: 'm1', conversationId: 'v1' }, now);
    const b = usageFor({ kind: 'message', id: 'm2', conversationId: 'v1' }, now);
    expect(a).toEqual({ kind: 'conversation', requestId: 'zap:conv:v1:2026-12' });
    expect(b.requestId).toBe(a.requestId);
    expect(usageFor({ kind: 'message', id: 'm3', conversationId: 'v1' }, new Date('2027-01-01T00:00:00Z')).requestId)
      .toBe('zap:conv:v1:2027-01');
  });
});

describe('estimateCost', () => {
  it('prices the default model and is free on the workspace key', () => {
    expect(estimateCost(4000, 400, false)).toEqual({ tokensIn: 1000, tokensOut: 100, costMicros: 150 });
    expect(estimateCost(4000, 400, true).costMicros).toBe(0);
    expect(estimateCost(-5, -5, false)).toEqual({ tokensIn: 0, tokensOut: 0, costMicros: 0 });
  });
});

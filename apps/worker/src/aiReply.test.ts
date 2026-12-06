import { describe, expect, it } from 'vitest';
import {
  AUTO_MAX_AGE_MINUTES,
  AUTO_PER_PERSON_DAILY,
  DRAFT_PER_PERSON_DAILY,
  ageMinutes,
  autoSendBlock,
  copilotCovers,
  draftBlock,
  type AiReplySettings,
} from './aiReply';

const settings: AiReplySettings = {
  workspace_id: 'ws',
  enabled: true,
  comments: true,
  messages: false,
  mode: 'auto',
  instructions: '',
  daily_cap: 50,
};

const ok = {
  dryRun: false,
  ageMinutes: 5,
  replyLength: 120,
  limit: 2200,
  sentToday: 3,
  dailyCap: 50,
  sentToPersonToday: 0,
};

describe('copilotCovers', () => {
  it('follows the master switch and the per-kind switches', () => {
    expect(copilotCovers(settings, 'comment')).toBe(true);
    expect(copilotCovers(settings, 'message')).toBe(false);
    expect(copilotCovers({ ...settings, enabled: false }, 'comment')).toBe(false);
    expect(copilotCovers(null, 'comment')).toBe(false);
  });
});

describe('ageMinutes', () => {
  it('measures from the created time and never goes negative', () => {
    const now = Date.parse('2026-12-06T12:00:00Z');
    expect(ageMinutes('2026-12-06T11:30:00Z', now)).toBe(30);
    expect(ageMinutes('2026-12-06T12:05:00Z', now)).toBe(0);
    expect(ageMinutes('not a date', now)).toBe(0);
  });
});

describe('autoSendBlock', () => {
  it('lets a fresh, short reply under every cap go out', () => {
    expect(autoSendBlock(ok)).toBeNull();
  });

  it('keeps a draft in dry-run mode', () => {
    expect(autoSendBlock({ ...ok, dryRun: true })).toMatch(/dry-run/);
  });

  it('never auto-answers an old message', () => {
    expect(autoSendBlock({ ...ok, ageMinutes: AUTO_MAX_AGE_MINUTES + 1 })).toMatch(/Older than/);
  });

  it('respects the platform length limit', () => {
    expect(autoSendBlock({ ...ok, replyLength: 300, limit: 280 })).toMatch(/280 character/);
  });

  it('stops at the daily cap', () => {
    expect(autoSendBlock({ ...ok, sentToday: 50 })).toMatch(/Daily AI reply limit/);
  });

  it('stops talking to one person after a few automatic replies (bot-loop guard)', () => {
    expect(autoSendBlock({ ...ok, sentToPersonToday: AUTO_PER_PERSON_DAILY })).toMatch(/this person today/);
    expect(autoSendBlock({ ...ok, sentToPersonToday: AUTO_PER_PERSON_DAILY - 1 })).toBeNull();
  });
});

describe('draftBlock', () => {
  it('lets a draft be written under both limits', () => {
    expect(draftBlock({ draftsToday: 10, dailyCap: 50, draftsForPersonToday: 2 })).toBeNull();
  });

  it('stops writing drafts at the daily limit, so a comment flood cannot burn credits', () => {
    expect(draftBlock({ draftsToday: 50, dailyCap: 50, draftsForPersonToday: 0 })).toMatch(/Daily AI reply limit/);
  });

  it('stops writing drafts for one person after a few in a day (spam guard)', () => {
    expect(
      draftBlock({ draftsToday: 3, dailyCap: 50, draftsForPersonToday: DRAFT_PER_PERSON_DAILY }),
    ).toMatch(/this person today/);
  });
});

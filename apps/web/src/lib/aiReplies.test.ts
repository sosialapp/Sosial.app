import { describe, expect, it } from 'vitest';
import { AI_INSTRUCTIONS_MAX, draftIsOpen, validateAiSettingsPatch } from './aiReplies';

describe('validateAiSettingsPatch', () => {
  it('keeps only the fields sent, trimmed', () => {
    expect(validateAiSettingsPatch({ enabled: true, mode: 'auto', instructions: '  Be brief.  ' })).toEqual({
      patch: { enabled: true, mode: 'auto', instructions: 'Be brief.' },
    });
  });

  it('rejects wrong types and unknown modes', () => {
    expect(validateAiSettingsPatch({ enabled: 'yes' })).toHaveProperty('error');
    expect(validateAiSettingsPatch({ mode: 'yolo' })).toHaveProperty('error');
  });

  it('bounds the daily limit and the instructions', () => {
    expect(validateAiSettingsPatch({ daily_cap: 0 })).toHaveProperty('error');
    expect(validateAiSettingsPatch({ daily_cap: 2.5 })).toHaveProperty('error');
    expect(validateAiSettingsPatch({ daily_cap: '20' })).toEqual({ patch: { daily_cap: 20 } });
    expect(validateAiSettingsPatch({ instructions: 'x'.repeat(AI_INSTRUCTIONS_MAX + 1) })).toHaveProperty('error');
  });

  it('refuses an empty update', () => {
    expect(validateAiSettingsPatch({ workspace_id: 'other' })).toEqual({ error: 'Nothing to save.' });
  });
});

describe('draftIsOpen', () => {
  it('is true only for drafts a person can still act on', () => {
    expect(draftIsOpen('pending')).toBe(true);
    expect(draftIsOpen('needs_human')).toBe(true);
    expect(draftIsOpen('failed')).toBe(true);
    expect(draftIsOpen('sending')).toBe(false);
    expect(draftIsOpen('sent')).toBe(false);
  });
});

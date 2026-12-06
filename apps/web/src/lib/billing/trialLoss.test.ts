import { describe, expect, it } from 'vitest';
import { daysLeft, trialLosses } from './trialLoss';

describe('trialLosses', () => {
  it('lists what Solo has over Free, best first', () => {
    expect(trialLosses('solo').map((l) => l.key)).toEqual(['lsScheduled', 'lsAi', 'lsWatermark']);
    expect(trialLosses('solo')[1].vars).toEqual({ n: 500, free: 20 });
  });
  it('is empty for Free', () => {
    expect(trialLosses('free')).toEqual([]);
  });
});

describe('daysLeft', () => {
  const now = Date.parse('2026-12-05T10:00:00Z');
  it('rounds up and never goes negative', () => {
    expect(daysLeft('2026-12-08T09:00:00Z', now)).toBe(3);
    expect(daysLeft('2026-12-05T11:00:00Z', now)).toBe(1);
    expect(daysLeft('2026-12-01T00:00:00Z', now)).toBe(0);
    expect(daysLeft(null, now)).toBe(null);
  });
});

import { describe, expect, it } from 'vitest';
import { freePlanStage, parseFreePlan, resetLabel } from './freePlan';
import { freePlanMessages } from './i18n/freePlan';

const s = (used: number) => ({ active: true, limit: 20, used, resetsOn: '2027-01-01' });

describe('free plan', () => {
  it('locks nothing unless the answer is clearly active', () => {
    for (const v of [null, undefined, {}, 'x', { active: false }, { active: true }, { active: true, limit: 0, used: 0 }]) {
      expect(parseFreePlan(v).active).toBe(false);
    }
    expect(parseFreePlan(s(4))).toEqual(s(4));
  });

  it('nudges from three quarters and says when it is full', () => {
    expect(freePlanStage(s(14))).toBe('ok');
    expect(freePlanStage(s(15))).toBe('near');
    expect(freePlanStage(s(20))).toBe('full');
    expect(freePlanStage(s(25))).toBe('full');
  });

  it('names the reset day in UTC', () => {
    expect(resetLabel('2027-01-01', 'en-GB')).toBe('1 January');
    expect(resetLabel('')).toBe('');
  });

  it('has every message in every language', () => {
    const keys = Object.keys(freePlanMessages.en).sort();
    for (const [locale, m] of Object.entries(freePlanMessages)) {
      expect(Object.keys(m).sort(), locale).toEqual(keys);
      for (const k of keys) {
        const vars = (t: string) => (t.match(/\{\w+\}/g) ?? []).sort();
        expect(vars(m[k]), `${locale} ${k}`).toEqual(vars(freePlanMessages.en[k]));
        expect(m[k]).not.toContain('\u2014');
      }
    }
  });
});

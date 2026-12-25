import { describe, expect, it } from 'vitest';
import { cleanFormGate, formStatus, FORM_LIMIT_MAX, gateProblem, responsesCount, timeLeft } from './linkForms';
import { cleanBlockData } from './linkBlocks';

const T = Date.parse('2026-12-20T12:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();

describe('form response limit and timing (p308)', () => {
  it('cleans the limit and times, dropping what is malformed', () => {
    expect(cleanFormGate({})).toEqual({});
    expect(cleanFormGate({ limit: 50, opens: '2026-12-20T10:00:00Z', closes: '2026-12-24T18:00:00+08:00' })).toEqual({
      limit: 50,
      opens: '2026-12-20T10:00:00.000Z',
      closes: '2026-12-24T10:00:00.000Z',
    });
    // The phone keeps the limit as typed text.
    expect(cleanFormGate({ limit: ' 12 ' })).toEqual({ limit: 12 });
    expect(cleanFormGate({ limit: 2.7 })).toEqual({ limit: 2 });
    expect(cleanFormGate({ limit: 10 ** 9 })).toEqual({ limit: FORM_LIMIT_MAX });
    for (const bad of [0, -3, '', 'lots', null, Number.NaN]) expect(cleanFormGate({ limit: bad })).toEqual({});
    expect(cleanFormGate({ opens: 'someday', closes: 42 })).toEqual({});
  });

  it('says why a limit or times cannot be saved', () => {
    expect(gateProblem({})).toBeNull();
    expect(gateProblem({ limit: 50 })).toBeNull();
    expect(gateProblem({ limit: '' })).toBeNull();
    expect(gateProblem({ limit: 0 })).toMatch(/whole number/);
    expect(gateProblem({ limit: '1.5' })).toMatch(/whole number/);
    expect(gateProblem({ limit: FORM_LIMIT_MAX + 1 })).toMatch(/whole number/);
    expect(gateProblem({ opens: iso(T), closes: iso(T) })).toBe('The form must close after it opens.');
    expect(gateProblem({ opens: iso(T), closes: iso(T - 1000) })).toBe('The form must close after it opens.');
    expect(gateProblem({ opens: iso(T), closes: iso(T + 60_000) })).toBeNull();
    expect(gateProblem({ closes: iso(T - 864e5) })).toBeNull();
  });

  it('is open with no settings, whatever the count', () => {
    expect(formStatus({}, 10_000, T)).toEqual({ state: 'open' });
    expect(formStatus({}, null, T)).toEqual({ state: 'open' });
  });

  it('fills up at its limit, counting only when the count is known', () => {
    expect(formStatus({ limit: 50 }, 49, T)).toEqual({ state: 'open' });
    expect(formStatus({ limit: 50 }, 50, T)).toEqual({ state: 'full' });
    expect(formStatus({ limit: 50 }, 51, T)).toEqual({ state: 'full' });
    expect(formStatus({ limit: 50 }, null, T)).toEqual({ state: 'open' });
  });

  it('opens and closes on time', () => {
    const gate = { opens: iso(T), closes: iso(T + 3600_000) };
    expect(formStatus(gate, 0, T - 1)).toEqual({ state: 'soon', opens: gate.opens });
    expect(formStatus(gate, 0, T)).toEqual({ state: 'open', closes: gate.closes });
    expect(formStatus(gate, 0, T + 3600_000 - 1)).toEqual({ state: 'open', closes: gate.closes });
    expect(formStatus(gate, 0, T + 3600_000)).toEqual({ state: 'closed', closes: gate.closes });
  });

  it('puts the times before the limit', () => {
    const gate = { limit: 5, opens: iso(T + 1000), closes: iso(T + 9000) };
    expect(formStatus(gate, 5, T).state).toBe('soon');
    expect(formStatus(gate, 5, T + 9000).state).toBe('closed');
    expect(formStatus(gate, 5, T + 5000).state).toBe('full');
    expect(formStatus(gate, 4, T + 5000).state).toBe('open');
  });

  it('reads the count and the time left in plain words', () => {
    expect(responsesCount(12, 50)).toBe('12 / 50 responses');
    expect(responsesCount(0, 1)).toBe('0 / 1 response');
    expect(responsesCount(1)).toBe('1 response');
    expect(responsesCount(7)).toBe('7 responses');
    expect(timeLeft(iso(T + (2 * 1440 + 3 * 60) * 60_000), T)).toBe('2 days 3 h');
    expect(timeLeft(iso(T + 1440 * 60_000), T)).toBe('1 day');
    expect(timeLeft(iso(T + 310 * 60_000), T)).toBe('5 h 10 min');
    expect(timeLeft(iso(T + 120 * 60_000), T)).toBe('2 h');
    expect(timeLeft(iso(T + 30_000), T)).toBe('1 min');
    expect(timeLeft(iso(T), T)).toBeNull();
    expect(timeLeft(iso(T - 1), T)).toBeNull();
  });

  it('is kept in the form block when it is saved', () => {
    const data = cleanBlockData('form', { fields: [{ id: 'abcd', type: 'short', label: 'Name' }], limit: '25', opens: 'nope', closes: '2026-12-24T18:00:00Z' });
    expect(data.limit).toBe(25);
    expect(data.opens).toBeUndefined();
    expect(data.closes).toBe('2026-12-24T18:00:00.000Z');
    expect(cleanBlockData('form', { fields: [{ id: 'abcd', type: 'short', label: 'Name' }] })).not.toHaveProperty('limit');
  });
});

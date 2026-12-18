import { describe, expect, it } from 'vitest';
import { levelOf, readSetup, setupFromRow, setupToRow } from './settings';

const CH = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const ids = new Set([CH]);

describe('setupFromRow', () => {
  it('fills defaults for a workspace with no settings yet', () => {
    const s = setupFromRow(null);
    expect(s.enabled).toBe(false);
    expect(s.goals).toEqual({ main: 'sales', posts_per_week: 5, report_email: true });
    expect(s.guardrails).toEqual({ banned_words: [], max_per_person_daily: 10, auto_daily: 30 });
    expect(s.autonomy.conversations['*']).toBe('approve');
    expect(s.role.sells).toBe(true);
  });

  it('reads the Phase 2 and 3 row (suggest means ask me)', () => {
    const s = setupFromRow({
      enabled: true,
      role: { about: 'Schedules posts', sells: true, business_type: 'Software', timezone: 'Mars/Base' },
      goals: {},
      guardrails: {},
      autonomy: { conversations: { '*': 'suggest', [CH]: 'auto' }, posting: 'off' },
    });
    expect(s.role.business_type).toBe('Software');
    expect(s.role.timezone).toBe('');
    expect(s.autonomy.conversations).toEqual({ '*': 'approve', [CH]: 'auto' });
    expect(s.autonomy.posting).toEqual({ '*': 'off' });
  });
});

describe('readSetup', () => {
  const good = {
    enabled: true,
    role: { business_type: 'School', about: 'Tuition for ages 7 to 12.', sells: false, tone: 'Warm', timezone: 'Asia/Kuala_Lumpur', faq: [{ q: 'Fees?', a: 'RM300 a month.' }, { q: '', a: '' }] },
    goals: { main: 'bookings', posts_per_week: '3' },
    guardrails: { banned_words: 'cheap, guarantee,  cheap ', max_per_person_daily: 50, auto_daily: -4 },
    autonomy: { conversations: { '*': 'approve', [CH]: 'auto', [OTHER]: 'auto' }, posting: { [CH]: 'off' }, report: { '*': 'auto' } },
    paused: true,
    extra: 'dropped',
  };

  it('keeps what is valid and caps the rest', () => {
    const r = readSetup(good, ids);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.role.faq).toEqual([{ q: 'Fees?', a: 'RM300 a month.' }]);
    expect(r.value.role.sells).toBe(false);
    expect(r.value.goals).toEqual({ main: 'bookings', posts_per_week: 3, report_email: true });
    const off = readSetup({ ...good, goals: { main: 'sales', report_email: false } }, ids);
    expect(off.ok && off.value.goals.report_email).toBe(false);
    expect(r.value.guardrails).toEqual({ banned_words: ['cheap', 'guarantee'], max_per_person_daily: 10, auto_daily: 0 });
    // A channel from elsewhere is dropped; unknown skills too; the default stays.
    expect(r.value.autonomy).toEqual({ conversations: { '*': 'approve', [CH]: 'auto' }, posting: { [CH]: 'off', '*': 'approve' } });
    expect(Object.keys(setupToRow(r.value))).toEqual(['enabled', 'role', 'goals', 'guardrails', 'autonomy']);
  });

  it('refuses what a person must fix', () => {
    expect(readSetup({ ...good, role: { ...good.role, timezone: 'Nowhere/City' } }, ids)).toMatchObject({ ok: false });
    expect(readSetup({ ...good, role: { ...good.role, faq: [{ q: 'Fees?', a: '' }] } }, ids)).toMatchObject({ ok: false });
    expect(readSetup({ ...good, goals: { main: 'world domination' } }, ids)).toMatchObject({ ok: false });
    expect(readSetup({ ...good, autonomy: { conversations: { [CH]: 'yolo' } } }, ids)).toMatchObject({ ok: false });
    expect(readSetup({ ...good, guardrails: { banned_words: Array.from({ length: 101 }, (_, i) => `w${i}`) } }, ids)).toMatchObject({ ok: false });
    expect(readSetup({ ...good, role: { ...good.role, about: 'x'.repeat(1501) } }, ids)).toMatchObject({ ok: false });
  });

  it('leaves the timezone out when empty, so the posts zone is used', () => {
    const r = readSetup({ ...good, role: { ...good.role, timezone: '' } }, ids);
    expect(r.ok && 'timezone' in setupToRow(r.value).role).toBe(false);
  });
});

describe('levelOf', () => {
  it('maps every stored level', () => {
    expect([levelOf('off'), levelOf('suggest'), levelOf('approve'), levelOf('auto'), levelOf('x')]).toEqual(['off', 'approve', 'approve', 'auto', null]);
  });
});

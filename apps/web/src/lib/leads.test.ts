import { describe, expect, it } from 'vitest';
import { cleanRules, countryCode, guessColumns, parseTable, readHeat, readPeople, rulesText, sameRules, toHeat, toPhone } from './leads';

describe('heat', () => {
  it('reads and writes one number', () => {
    expect(readHeat(null)).toBeNull();
    expect(readHeat(16)).toBeNull();
    for (let h = 1; h <= 15; h++) {
      const r = readHeat(h)!;
      expect(toHeat(r.band, r.bars)).toBe(h);
    }
    expect([readHeat(5)?.band, readHeat(6)?.band, readHeat(10)?.band, readHeat(11)?.band]).toEqual(['cold', 'warm', 'warm', 'hot']);
  });
});

describe('groups', () => {
  it('compares what counts', () => {
    expect(cleanRules({ heat: [], tags: ['b', 'a'], promo: undefined })).toEqual({ tags: ['a', 'b'] });
    expect(sameRules({ heat: ['hot', 'warm'], stage: [] }, { heat: ['warm', 'hot'] })).toBe(true);
    expect(sameRules({}, { chat: 'week' })).toBe(false);
  });
  it('says a group in words', () => {
    expect(rulesText({})).toBe('Everyone');
    expect(rulesText({ heat: ['warm', 'hot'], tags: ['VIP'], promo: 'yes' })).toBe('Hot or Warm, tag VIP, Agreed to promotions');
  });
});

describe('phone numbers', () => {
  it('makes one full number out of the ways people write it', () => {
    for (const t of ['012-345 6789', '+60 12-345 6789', '60123456789', '0060123456789', '123456789', "'+60123456789", '+60 (0)12 345 6789', '60123456789.0']) expect(toPhone(t, '60'), t).toBe('60123456789');
    expect(toPhone('01112345678', '60')).toBe('601112345678');
    expect(toPhone('1112345678', '60')).toBe('601112345678');
    expect(toPhone('6591234567', '60')).toBe('6591234567');
    expect(toPhone('+44 7700 900123', '60')).toBe('447700900123');
  });
  it('leaves out what it cannot be sure of', () => {
    for (const t of ['', '6.01235E+10', '12345', 'Ali 0123', '312345678', '+0123456789']) expect(toPhone(t, '60'), t).toBeNull();
    expect(toPhone('0123456789', '')).toBeNull();
  });
  it('never joins two numbers into one', () => {
    expect(toPhone('012-345 6789 / 019-876 5432', '60')).toBeNull();
    expect(toPhone('012-345 6789 / 019', '60')).toBeNull();
  });
  it('knows the country of a full number', () => {
    expect([countryCode('+60 12'), countryCode('6737123456'), countryCode('+1 555'), countryCode('')]).toEqual(['60', '673', '1', '']);
  });
});

describe('lists', () => {
  it('reads commas, semicolons, tabs and quotes', () => {
    expect(parseTable('\uFEFFName,Phone\r\n"Tan, ""Ah"" Kow",012\r\n\r\n')).toEqual([['Name', 'Phone'], ['Tan, "Ah" Kow', '012']]);
    expect(parseTable('a;b,c;d')).toEqual([['a', 'b,c', 'd']]);
    expect(parseTable('a\tb\n"two\nlines"\tx')).toEqual([['a', 'b'], ['two\nlines', 'x']]);
  });
  it('finds the columns with and without titles', () => {
    expect(guessColumns(parseTable('Email,Nama,No Tel\na@b.co,Siti,0123456789'), '60')).toEqual({ phone: 2, name: 1, header: true });
    expect(guessColumns(parseTable('0123456789,Siti\n0198765432,Ali'), '60')).toEqual({ phone: 0, name: 1, header: false });
    expect(guessColumns(parseTable('0123456789\n0198765432'), '60')).toEqual({ phone: 0, name: -1, header: false });
    expect(guessColumns([], '60')).toEqual({ phone: 0, name: -1, header: false });
  });
  it('counts each person once', () => {
    const rows = parseTable('Name,Phone\n,0123456789\nSiti,+60123456789\nAli,abc\nMei,0198765432');
    expect(readPeople(rows, guessColumns(rows, '60'), '60')).toEqual({ people: [{ phone: '60123456789', name: 'Siti' }, { phone: '60198765432', name: 'Mei' }], twice: 1, unclear: ['abc'] });
  });
});

import { describe, expect, it, vi } from 'vitest';
import { countryFromHeader, recordSigninCountry } from './signinCountry';

describe('sign-in country', () => {
  it('accepts real country codes only', () => {
    expect(countryFromHeader('my')).toBe('MY');
    expect(countryFromHeader(' SG ')).toBe('SG');
    expect(countryFromHeader('XX')).toBeNull();
    expect(countryFromHeader('T1')).toBeNull();
    expect(countryFromHeader('')).toBeNull();
    expect(countryFromHeader(null)).toBeNull();
    expect(countryFromHeader('USA')).toBeNull();
  });

  it('writes once, then throttles per user and country', () => {
    const rpc = vi.fn(async () => ({ error: null }));
    const sb = { rpc } as never;
    expect(recordSigninCountry(sb, 'u1', 'MY', 1_000)).toBe(true);
    expect(recordSigninCountry(sb, 'u1', 'MY', 2_000)).toBe(false);
    expect(recordSigninCountry(sb, 'u1', 'SG', 3_000)).toBe(true); // moved country: write now
    expect(recordSigninCountry(sb, 'u1', 'MY', 1_000 + 7 * 3600_000)).toBe(true);
    expect(recordSigninCountry(sb, 'u2', null, 1_000)).toBe(false);
    expect(rpc).toHaveBeenCalledTimes(3);
    expect(rpc).toHaveBeenCalledWith('set_my_country', { p_country: 'MY' });
  });
});

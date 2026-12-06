import { describe, expect, it } from 'vitest';
import { formatPrice, parsePrice, premiumMessage, readPremiumInfo } from './premiumHandles';
import { linkWriteError } from './linkPage';

describe('premium handles', () => {
  it('shows prices in the handle’s currency', () => {
    expect(formatPrice(4900, 'usd')).toBe('$49');
    expect(formatPrice(4950, 'usd')).toBe('$49.50');
    expect(formatPrice(19900, 'myr')).toMatch(/^MYR\s199$/);
  });

  it('reads prices an admin types, and refuses the rest', () => {
    expect(parsePrice('49')).toBe(4900);
    expect(parsePrice(' 1,299.5 ')).toBe(129950);
    expect(parsePrice('0.99')).toBeNull();
    expect(parsePrice('49.999')).toBeNull();
    expect(parsePrice('-5')).toBeNull();
    expect(parsePrice('free')).toBeNull();
  });

  it('trusts only a well-formed answer about a handle', () => {
    expect(readPremiumInfo({ handle: 'shop', price_cents: 4900, currency: 'usd', state: 'available' })).toEqual({ handle: 'shop', price_cents: 4900, currency: 'usd', state: 'available' });
    expect(readPremiumInfo({ handle: 'shop', price_cents: '49', currency: 'usd', state: 'available' })).toBeNull();
    expect(readPremiumInfo({ handle: 'shop', price_cents: 4900, currency: 'usd', state: 'free' })).toBeNull();
    expect(readPremiumInfo(null)).toBeNull();
  });

  it('says plainly where a handle stands', () => {
    const info = { handle: 'shop', price_cents: 4900, currency: 'usd' };
    expect(premiumMessage({ ...info, state: 'available' })).toContain('$49, paid once');
    expect(premiumMessage({ ...info, state: 'held' })).toContain('someone is buying it right now');
    expect(premiumMessage({ ...info, state: 'sold' })).toBe('That name is taken. Try another.');
    expect(premiumMessage({ ...info, state: 'yours' })).toBe('@shop is yours.');
    expect(linkWriteError('handle_premium: that handle is for sale')).toBe('That’s a premium handle. Buy it to use it.');
  });
});

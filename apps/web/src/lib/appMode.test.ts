import { describe, expect, it } from 'vitest';
import { cleanMode, MODE_HOME, modeCookie, modeForPath } from './appMode';

describe('app mode', () => {
  it('knows which mode a page belongs to', () => {
    expect(modeForPath('/link-page')).toBe('link');
    expect(modeForPath('/link-page?view=shop')).toBe('link');
    expect(modeForPath('/crm')).toBe('crm');
    expect(modeForPath('/crm/leads')).toBe('crm');
    expect(modeForPath('/dashboard')).toBe('social');
    expect(modeForPath('/calendar/month')).toBe('social');
    expect(modeForPath('/community/automations')).toBe('social');
  });

  it('leaves shared pages to the last mode', () => {
    expect(modeForPath('/profile')).toBe(null);
    expect(modeForPath('/channels')).toBe(null);
    expect(modeForPath('/billing/plans')).toBe(null);
    expect(modeForPath('/team')).toBe(null);
  });

  it('defaults to Social media', () => {
    expect(cleanMode(undefined)).toBe('social');
    expect(cleanMode('weird')).toBe('social');
    expect(cleanMode('link')).toBe('link');
    expect(cleanMode('crm')).toBe('crm');
  });

  it('starts each mode on its own page and saves the choice for a year', () => {
    expect(MODE_HOME).toEqual({ social: '/dashboard', link: '/link-page', crm: '/crm' });
    expect(modeCookie('link')).toBe('sosial_mode=link; path=/; max-age=31536000; samesite=lax');
  });
});

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CAPTCHA_VERIFY_URL, captchaProvider, hasHumanCookie, humanCookie, turnstileEnabled, TURNSTILE_COOKIE } from './turnstile';

const keys = [
  'TURNSTILE_SECRET_KEY',
  'NEXT_PUBLIC_TURNSTILE_SITE_KEY',
  'CAPTCHA_SECRET_KEY',
  'NEXT_PUBLIC_CAPTCHA_SITE_KEY',
  'NEXT_PUBLIC_CAPTCHA_PROVIDER',
] as const;
const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));

beforeEach(() => {
  process.env.TURNSTILE_SECRET_KEY = 'test-secret';
  process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY = 'test-site-key';
});

afterEach(() => {
  for (const k of keys) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const request = (cookie?: string) =>
  new Request('https://example.com/auth/callback', { headers: cookie ? { cookie } : {} });

describe('Turnstile human cookie', () => {
  it('accepts a freshly signed cookie', () => {
    const c = humanCookie();
    expect(c.name).toBe(TURNSTILE_COOKIE);
    expect(hasHumanCookie(request(`${c.name}=${c.value}`))).toBe(true);
  });

  it('rejects a missing, tampered or expired cookie', () => {
    expect(hasHumanCookie(request())).toBe(false);
    const c = humanCookie();
    expect(hasHumanCookie(request(`${c.name}=${c.value.slice(0, -2)}xx`))).toBe(false);
    expect(hasHumanCookie(request(`${c.name}=${Date.now() - 1000}.${c.value.split('.')[1]}`))).toBe(false);
  });

  it('takes the provider-neutral key names and picks hCaptcha when asked', () => {
    delete process.env.TURNSTILE_SECRET_KEY;
    delete process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
    expect(turnstileEnabled()).toBe(false);
    process.env.CAPTCHA_SECRET_KEY = 'h-secret';
    process.env.NEXT_PUBLIC_CAPTCHA_SITE_KEY = 'h-site';
    expect(turnstileEnabled()).toBe(true);
    expect(captchaProvider()).toBe('turnstile');
    process.env.NEXT_PUBLIC_CAPTCHA_PROVIDER = 'hcaptcha';
    expect(CAPTCHA_VERIFY_URL[captchaProvider()]).toBe('https://api.hcaptcha.com/siteverify');
    const c = humanCookie();
    expect(hasHumanCookie(request(`${c.name}=${c.value}`))).toBe(true);
  });

  it('is inert when the keys are not configured', () => {
    delete process.env.TURNSTILE_SECRET_KEY;
    delete process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
    expect(hasHumanCookie(request())).toBe(true);
  });
});

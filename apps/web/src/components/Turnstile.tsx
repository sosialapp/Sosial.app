'use client';

import { useEffect, useRef } from 'react';

/**
 * The sign-up bot check: Cloudflare Turnstile (default) or hCaptcha, picked
 * with NEXT_PUBLIC_CAPTCHA_PROVIDER. The older NEXT_PUBLIC_TURNSTILE_SITE_KEY
 * name still works for the site key.
 */
export const CAPTCHA_PROVIDER: 'turnstile' | 'hcaptcha' =
  process.env.NEXT_PUBLIC_CAPTCHA_PROVIDER === 'hcaptcha' ? 'hcaptcha' : 'turnstile';
export const TURNSTILE_SITE_KEY =
  process.env.NEXT_PUBLIC_CAPTCHA_SITE_KEY || process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || '';

/** Turnstile and hCaptcha share this explicit-render API. */
type CaptchaApi = {
  render: (el: HTMLElement, options: Record<string, unknown>) => string;
  reset: (id?: string) => void;
  remove: (id?: string) => void;
};

declare global {
  interface Window {
    turnstile?: CaptchaApi;
    hcaptcha?: CaptchaApi;
  }
}

const SCRIPT = {
  turnstile: 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit',
  hcaptcha: 'https://js.hcaptcha.com/1/api.js?render=explicit',
};

const api = (): CaptchaApi | undefined => (typeof window === 'undefined' ? undefined : window[CAPTCHA_PROVIDER]);

let script: Promise<void> | null = null;

function loadCaptcha(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (api()) return Promise.resolve();
  if (script) return script;
  script = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = SCRIPT[CAPTCHA_PROVIDER];
    s.async = true;
    s.defer = true;
    s.onload = () => resolve();
    s.onerror = () => {
      script = null;
      reject(new Error('The bot check could not load.'));
    };
    document.head.appendChild(s);
  });
  return script;
}

/**
 * The bot check for sign-up and Google. Draws only when a site key is
 * configured; otherwise it is silent and the form keeps working. `resetKey`
 * makes a new token after a failed submit.
 */
export default function Turnstile({
  onToken,
  resetKey = 0,
  theme = 'light',
  className = '',
}: {
  onToken: (token: string | null) => void;
  resetKey?: number;
  theme?: 'light' | 'dark' | 'auto';
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);
  const callback = useRef(onToken);
  callback.current = onToken;

  useEffect(() => {
    if (!TURNSTILE_SITE_KEY) {
      callback.current(null);
      return;
    }
    let gone = false;
    void loadCaptcha()
      .then(() => {
        const captcha = api();
        if (gone || !box.current || !captcha) return;
        const shared = {
          sitekey: TURNSTILE_SITE_KEY,
          callback: (token: string) => callback.current(token),
          'expired-callback': () => callback.current(null),
          'error-callback': () => callback.current(null),
        };
        widget.current = captcha.render(
          box.current,
          CAPTCHA_PROVIDER === 'hcaptcha'
            ? { ...shared, theme: theme === 'dark' ? 'dark' : 'light' }
            : { ...shared, theme, size: 'flexible', action: 'auth' },
        );
      })
      .catch(() => callback.current(null));
    return () => {
      gone = true;
      const captcha = api();
      if (widget.current && captcha) captcha.remove(widget.current);
      widget.current = null;
    };
  }, [theme]);

  useEffect(() => {
    const captcha = api();
    if (!widget.current || !captcha) return;
    captcha.reset(widget.current);
    callback.current(null);
  }, [resetKey]);

  if (!TURNSTILE_SITE_KEY) return null;
  return <div ref={box} className={`w-full ${className}`} />;
}

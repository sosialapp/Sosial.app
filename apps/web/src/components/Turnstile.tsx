'use client';

import { useEffect, useRef } from 'react';

export const TURNSTILE_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? '';

type TurnstileApi = {
  render: (el: HTMLElement, options: Record<string, unknown>) => string;
  reset: (id?: string) => void;
  remove: (id?: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let script: Promise<void> | null = null;

function loadTurnstile(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.turnstile) return Promise.resolve();
  if (script) return script;
  script = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    s.async = true;
    s.defer = true;
    s.onload = () => resolve();
    s.onerror = () => {
      script = null;
      reject(new Error('Turnstile could not load.'));
    };
    document.head.appendChild(s);
  });
  return script;
}

/**
 * Cloudflare Turnstile for sign-up and Google. Draws only when
 * NEXT_PUBLIC_TURNSTILE_SITE_KEY is configured; otherwise it is silent and
 * the form keeps working. `resetKey` makes a new token after a failed submit.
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
    void loadTurnstile()
      .then(() => {
        if (gone || !box.current || !window.turnstile) return;
        widget.current = window.turnstile.render(box.current, {
          sitekey: TURNSTILE_SITE_KEY,
          theme,
          size: 'flexible',
          action: 'auth',
          callback: (token: string) => callback.current(token),
          'expired-callback': () => callback.current(null),
          'error-callback': () => callback.current(null),
        });
      })
      .catch(() => callback.current(null));
    return () => {
      gone = true;
      if (widget.current && window.turnstile) window.turnstile.remove(widget.current);
      widget.current = null;
    };
  }, [theme]);

  useEffect(() => {
    if (!widget.current || !window.turnstile) return;
    window.turnstile.reset(widget.current);
    callback.current(null);
  }, [resetKey]);

  if (!TURNSTILE_SITE_KEY) return null;
  return <div ref={box} className={`w-full ${className}`} />;
}

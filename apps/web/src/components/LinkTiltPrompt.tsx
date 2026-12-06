'use client';

import { useEffect, useState } from 'react';
import { TILT_ASK_EVENT, tiltAskNow } from '@/components/linkTilt';

/** Shown once per visit at most; it leaves after this long if not tapped. */
const SHOW_FOR_MS = 10_000;
const SEEN_KEY = 'lp-tilt-prompted';

/**
 * "Turn on tilt": on iPhones the moving background can follow the phone only
 * after the visitor allows motion access, which iOS asks from a tap. While
 * that's needed (components/linkTilt sends TILT_ASK_EVENT), a small button in
 * the page's own button style offers it. Any other tap on the page asks too;
 * the button just says the feature is there. Once per visit, and it leaves
 * after a few seconds; never on other phones or computers.
 */
export default function LinkTiltPrompt() {
  const [ask, setAsk] = useState<(() => void) | null>(null);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    let hide: ReturnType<typeof setTimeout> | undefined;
    let wait: ReturnType<typeof setTimeout> | undefined;
    const on = (e: Event) => {
      const fn = (e as CustomEvent<(() => void) | null>).detail;
      if (!fn) {
        clearTimeout(wait);
        wait = undefined;
        setAsk(null);
        setShown(false);
        return;
      }
      setAsk(() => fn);
      if (wait) return; // already on its way
      let seen = false;
      try {
        seen = sessionStorage.getItem(SEEN_KEY) === '1';
      } catch {
        /* private mode: show it anyway */
      }
      if (seen) return;
      // A moment after the page settles, so it doesn't land on top of the first paint.
      wait = setTimeout(() => {
        try {
          sessionStorage.setItem(SEEN_KEY, '1');
        } catch {
          /* private mode */
        }
        setShown(true);
        hide = setTimeout(() => setShown(false), SHOW_FOR_MS);
      }, 1200);
    };
    addEventListener(TILT_ASK_EVENT, on);
    // Sent before this loaded: pick it up now.
    const now = tiltAskNow();
    if (now) on(new CustomEvent(TILT_ASK_EVENT, { detail: now }));
    return () => {
      removeEventListener(TILT_ASK_EVENT, on);
      clearTimeout(hide);
      clearTimeout(wait);
    };
  }, []);

  if (!ask || !shown) return null;
  return (
    <button
      type="button"
      onClick={() => {
        ask();
        setShown(false);
      }}
      className="lp-btn lp-tilt-prompt fixed bottom-5 left-1/2 z-20 inline-flex -translate-x-1/2 items-center gap-2 px-4 py-2.5 text-[0.8125em] font-semibold"
    >
      <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="7" y="2.5" width="10" height="19" rx="2.5" transform="rotate(-14 12 12)" />
        <path d="M3 8.5c-.8 1.1-1.2 2.3-1.2 3.5M21 15.5c.8-1.1 1.2-2.3 1.2-3.5" />
      </svg>
      Turn on tilt
    </button>
  );
}

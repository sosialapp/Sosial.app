'use client';

import { useEffect } from 'react';
import { X } from 'lucide-react';
import { BrandIcon, BRAND_NAMES } from '@/components/BrandIcon';
import { OFFERS, OFFERS_COPY, WELCOME_BACK_COPY } from '@/lib/offers';
import { ALL_TOUR_IDS, storageKey } from './steps';

/**
 * "What Sosial offers": a one-time card for new accounts, shown by Tour in
 * place of the first walkthrough; its button continues into that walkthrough.
 *
 * Who sees it: an account created in the last 7 days (the layout passes
 * `newUser`), on a device where no tour has run yet and the card was never
 * closed. Accounts that already did a tour before this shipped skip it.
 */

export const WELCOME_KEY = 'sosial-welcome-v1';

export function welcomePending(newUser: boolean): boolean {
  if (!newUser) return false;
  try {
    const ls = window.localStorage;
    if (ls.getItem(WELCOME_KEY) === '1') return false;
    return ALL_TOUR_IDS.every((id) => ls.getItem(storageKey(id)) !== '1');
  } catch {
    // Storage unreadable: stay quiet rather than show it on every visit.
    return false;
  }
}

export function markWelcomeSeen(): void {
  try {
    window.localStorage.setItem(WELCOME_KEY, '1');
  } catch {
    /* private mode */
  }
}

/**
 * Welcome back: the layout says this visit follows 14+ days away (mark_seen,
 * p246). The flag waits in storage until the card is closed, so a re-render
 * that no longer sees the gap can't take the card away.
 */
export const WELCOME_BACK_KEY = 'sosial-welcome-back-due';

export function noteReturning(): void {
  try {
    window.localStorage.setItem(WELCOME_BACK_KEY, '1');
  } catch {
    /* private mode */
  }
}

export function welcomeBackPending(): boolean {
  try {
    return window.localStorage.getItem(WELCOME_BACK_KEY) === '1';
  } catch {
    return false;
  }
}

export function markWelcomeBackSeen(): void {
  try {
    window.localStorage.removeItem(WELCOME_BACK_KEY);
  } catch {
    /* private mode */
  }
}

/** Logos are monochrome: black on the light theme, white on the dark one. */
const LOGO = 'h-[18px] w-[18px] text-black dark:text-white';

export default function Welcome({ onContinue, back = false }: { onContinue: () => void; back?: boolean }) {
  const copy = back ? WELCOME_BACK_COPY : OFFERS_COPY;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onContinue();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onContinue]);

  return (
    <div
      className="fixed inset-0 z-[70] grid place-items-center bg-[#0b1220]/55 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="welcome-title"
      data-welcome
    >
      <div className="relative flex max-h-[min(720px,calc(100vh-32px))] w-full max-w-lg flex-col overflow-hidden rounded-3xl border border-line bg-card text-ink shadow-[0_30px_80px_-30px_rgba(0,0,0,0.6)]">
        <button
          type="button"
          onClick={onContinue}
          aria-label="Close"
          className="absolute top-3 right-3 z-10 grid h-9 w-9 place-items-center rounded-full text-muted transition hover:bg-bone hover:text-ink"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
        <div className="px-6 pt-6 pb-3">
          <p className="eyebrow mb-1.5">{copy.eyebrow}</p>
          <h2 id="welcome-title" className="pr-8 font-display text-2xl font-extrabold tracking-tight">
            {copy.title}
          </h2>
          <p className="mt-1 text-sm text-muted">{copy.sub}</p>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto px-6 [scrollbar-width:thin]">
          {OFFERS.map((o) => (
            <li key={o.id} className="border-b border-line py-3 last:border-b-0" data-offer={o.id}>
              <div className="flex items-center gap-2">
                <p className="text-[15px] font-bold leading-snug">{o.title}</p>
                {o.tag ? (
                  <span className="rounded-full bg-accent px-2 py-0.5 text-[11px] font-extrabold uppercase tracking-wide text-[#0b1220]">
                    {o.tag}
                  </span>
                ) : null}
              </div>
              {o.note ? <p className="mt-0.5 text-[13px] leading-relaxed text-muted">{o.note}</p> : null}
              {o.channels.length ? (
                <ul
                  className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-2"
                  aria-label={o.channels.map((c) => BRAND_NAMES[c]).join(', ')}
                >
                  {o.channels.map((c) => (
                    <li key={c} className="flex" title={BRAND_NAMES[c]}>
                      <BrandIcon provider={c} mono className={LOGO} />
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ul>
        <div className="flex justify-end border-t border-line px-6 py-4">
          <button type="button" autoFocus onClick={onContinue} className="btn btn-primary">
            {copy.cta}
          </button>
        </div>
      </div>
    </div>
  );
}

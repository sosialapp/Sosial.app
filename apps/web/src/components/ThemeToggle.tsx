'use client';

import { useEffect, useRef, useState } from 'react';
import { Moon, Sun } from '@/components/icons';
import { paintBar, SITE_THEME_KEY, THEME_CLASS, THEME_KEY } from './ThemeScope';

function scopeRoot(anchor: HTMLElement | null): HTMLElement | null {
  return (
    anchor?.closest<HTMLElement>('[data-theme-root]') ??
    document.querySelector<HTMLElement>('[data-theme-root]')
  );
}

/** Light/dark switch for the ThemeScope it sits in; outside one it renders
 *  nothing. The app and the public pages each remember their own choice. */
export default function ThemeToggle({ quiet = false, labels }: { quiet?: boolean; labels?: { light: string; dark: string } }) {
  const btnRef = useRef<HTMLButtonElement>(null);
  const [dark, setDark] = useState(false);
  const [live, setLive] = useState(false);

  useEffect(() => {
    const root = scopeRoot(null);
    if (!root) return;
    setLive(true);
    const sync = () => setDark(root.classList.contains(THEME_CLASS));
    sync();
    window.addEventListener('sosial-theme', sync);
    return () => window.removeEventListener('sosial-theme', sync);
  }, []);

  if (!live) return null;

  const toggle = () => {
    const root = scopeRoot(btnRef.current);
    if (!root) return;
    const next = !root.classList.contains(THEME_CLASS);
    root.classList.toggle(THEME_CLASS, next);
    setDark(next);
    const site = root.dataset.themeRoot === 'site';
    if (site) paintBar(next);
    try {
      localStorage.setItem(site ? SITE_THEME_KEY : THEME_KEY, next ? 'dark' : 'light');
    } catch {
      /* private mode, theme just won't persist */
    }
    // Keep a second toggle on the same page (header + profile) in sync.
    window.dispatchEvent(new Event('sosial-theme'));
  };

  return (
    <button
      ref={btnRef}
      type="button"
      onClick={toggle}
      aria-label={dark ? (labels?.light ?? 'Switch to light mode') : (labels?.dark ?? 'Switch to dark mode')}
      aria-pressed={dark}
      className={
        quiet
          ? 'icon-btn'
          : 'flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-line bg-paper text-soft transition hover:bg-bone'
      }
    >
      {dark ? <Sun className="h-[18px] w-[18px]" aria-hidden="true" /> : <Moon className="h-[18px] w-[18px]" aria-hidden="true" />}
    </button>
  );
}

'use client';

import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { SITE_BAR } from '@/lib/siteBar';

/**
 * Dark-mode boundary: only what sits inside one of these can go dark.
 *
 * Two kinds, each with its own saved choice:
 *  - the app (no `site`): the saved choice, else the system setting.
 *  - `site`, every page before sign-in: dark unless the visitor picked light
 *    on one of those pages. The server sends it dark, and a one-line script
 *    puts a saved light choice on before the first paint, so neither flashes.
 */
export const THEME_KEY = 'sosial-theme';
export const SITE_THEME_KEY = 'sosial-site-theme';
export const THEME_CLASS = 'theme-dark';

/** The app's theme: the saved choice, else the system setting. */
export function resolveTheme(): boolean {
  try {
    const t = localStorage.getItem(THEME_KEY);
    if (t === 'dark') return true;
    if (t === 'light') return false;
    return matchMedia('(prefers-color-scheme: dark)').matches;
  } catch {
    return false;
  }
}

/** The public pages' theme: dark unless the visitor picked light. */
export function resolveSiteTheme(): boolean {
  try {
    return localStorage.getItem(SITE_THEME_KEY) !== 'light';
  } catch {
    return true;
  }
}

/** Colours the browser bar to match a public page's theme. */
export function paintBar(dark: boolean) {
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? SITE_BAR.dark : SITE_BAR.light);
}

const FIRST_PAINT = `try{if(localStorage.getItem('${SITE_THEME_KEY}')==='light'){document.currentScript.parentElement.classList.remove('${THEME_CLASS}');var m=document.querySelector('meta[name="theme-color"]');if(m)m.setAttribute('content','${SITE_BAR.light}')}}catch(e){}`;

// The layout effect is for moving between pages without a reload, where the
// script does not run. On the server it is a no-op.
const useBeforePaint = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export default function ThemeScope({ children, className = '', site = false }: {
  children: ReactNode;
  className?: string;
  /** A page before sign-in: dark by default, with its own saved choice. */
  site?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useBeforePaint(() => {
    const dark = site ? resolveSiteTheme() : resolveTheme();
    ref.current?.classList.toggle(THEME_CLASS, dark);
    if (site) paintBar(dark);
  }, [site]);

  return (
    <div
      ref={ref}
      data-theme-root={site ? 'site' : ''}
      className={site ? `site-theme ${THEME_CLASS} ${className}` : className || undefined}
      suppressHydrationWarning={site}
    >
      {site ? <script dangerouslySetInnerHTML={{ __html: FIRST_PAINT }} /> : null}
      {children}
    </div>
  );
}

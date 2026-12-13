'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { MODE_HOME, modeCookie, modeForPath, type AppMode } from '@/lib/appMode';

const EVENT = 'sosial:mode';

/**
 * The app mode (lib/appMode) for the rail and the masthead switch: the page's
 * own mode when it has one, else the last one used (the cookie, read by the
 * server layout as `initial`). Choosing a mode saves it and opens that mode's
 * start page; both components hear the change at once.
 */
export function useAppMode(initial: AppMode) {
  const pathname = usePathname();
  const router = useRouter();
  const [last, setLast] = useState<AppMode>(initial);
  const own = modeForPath(pathname);
  const mode = own ?? last;

  // A page that belongs to a mode makes it the last one used. Only when the
  // page changes: right after the switch is pressed the old page is still
  // showing, and writing its mode back then would undo the choice before the
  // new page loads (the middleware would bounce /dashboard to /link-page).
  useEffect(() => {
    if (!own) return;
    document.cookie = modeCookie(own);
    setLast(own);
  }, [own]);

  useEffect(() => {
    const on = (e: Event) => setLast((e as CustomEvent<AppMode>).detail);
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);

  const choose = useCallback((next: AppMode) => {
    // The cookie first: the layout reads it for pages both modes share.
    document.cookie = modeCookie(next);
    setLast(next);
    window.dispatchEvent(new CustomEvent<AppMode>(EVENT, { detail: next }));
    if (modeForPath(pathname) !== next) router.push(MODE_HOME[next]);
  }, [pathname, router]);

  return { mode, choose };
}

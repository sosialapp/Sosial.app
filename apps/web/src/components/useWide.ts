'use client';

import { useSyncExternalStore } from 'react';

const QUERY = '(min-width: 1024px)';

const subscribe = (changed: () => void) => {
  const mq = window.matchMedia(QUERY);
  mq.addEventListener('change', changed);
  return () => mq.removeEventListener('change', changed);
};

/** Computer width: the labelled menu and the newer page layouts. False on the server. */
export function useWide(): boolean {
  return useSyncExternalStore(subscribe, () => window.matchMedia(QUERY).matches, () => false);
}

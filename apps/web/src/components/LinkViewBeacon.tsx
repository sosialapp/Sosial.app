'use client';

import { useEffect } from 'react';

/** Counts one view per page load (real browsers only; bots skip JS). */
export default function LinkViewBeacon({ pageId }: { pageId: string }) {
  useEffect(() => {
    const body = JSON.stringify({ page_id: pageId, referrer: document.referrer || null });
    try {
      if (!navigator.sendBeacon?.('/api/link/view', new Blob([body], { type: 'application/json' }))) {
        void fetch('/api/link/view', { method: 'POST', body, headers: { 'content-type': 'application/json' }, keepalive: true });
      }
    } catch {
      /* stats must never break the page */
    }
  }, [pageId]);
  return null;
}

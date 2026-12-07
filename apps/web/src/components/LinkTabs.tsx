'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

/**
 * Make a hidden panel's pictures ready before it is shown. Lazy images never
 * load inside display:none, so without this the first switch would show
 * empty tiles that fill in a moment later.
 */
function warmImages(root: HTMLElement | null) {
  if (!root) return;
  for (const img of root.querySelectorAll<HTMLImageElement>('[role="tabpanel"][hidden] img[loading="lazy"]')) {
    img.loading = 'eager';
    img.decode?.().catch(() => {});
  }
}

/**
 * The page's Links / Shop switch. Both panels are rendered once and only the
 * chosen one is shown, so search engines and screen readers still get every
 * block and switching is instant (no fetch, no remount).
 *
 * After the first switch the root carries data-lp-switched, which tells the
 * page CSS (components/linkPage.css) to show blocks at rest instead of
 * replaying their entrance, so a switch never looks like a reload.
 */
export default function LinkTabs({ links, shop, defaultTab = 'links' }: { links: ReactNode; shop: ReactNode; defaultTab?: 'links' | 'shop' }) {
  const [tab, setTab] = useState<'links' | 'shop'>(defaultTab);
  const [switched, setSwitched] = useState(false);
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const tabs = [
    { id: 'links' as const, label: 'Links' },
    { id: 'shop' as const, label: 'Shop' },
  ];

  // Once the page has settled, fetch the other tab's pictures in the background.
  useEffect(() => {
    const warm = () => warmImages(ref.current);
    const idle = (globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    if (document.readyState === 'complete') {
      const handle = idle ? idle(warm, { timeout: 2000 }) : window.setTimeout(warm, 300);
      return () => (idle ? cancelIdleCallback(handle) : clearTimeout(handle));
    }
    addEventListener('load', warm, { once: true });
    return () => removeEventListener('load', warm);
  }, []);

  const choose = (next: 'links' | 'shop') => {
    if (next === tab) return;
    setSwitched(true);
    setTab(next);
  };

  return (
    <div ref={ref} className="lp-tabbed mt-6 w-full" {...(switched ? { 'data-lp-switched': '' } : {})}>
      <div role="tablist" aria-label="Page sections" className="lp-tabs" data-tab={tab}>
        <span className="lp-tabs-thumb" aria-hidden="true" />
        {tabs.map((t) => (
          <button
            key={t.id}
            id={`${id}-${t.id}`}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            aria-controls={`${id}-panel-${t.id}`}
            onClick={() => choose(t.id)}
            // A pointer on its way to the other tab: start its pictures now if they haven't yet.
            onPointerEnter={() => warmImages(ref.current)}
            onFocus={() => warmImages(ref.current)}
            className="lp-tab"
          >
            {t.label}
          </button>
        ))}
      </div>
      <div id={`${id}-panel-links`} role="tabpanel" aria-labelledby={`${id}-links`} className="mt-3" hidden={tab !== 'links'}>
        {links}
      </div>
      <div id={`${id}-panel-shop`} role="tabpanel" aria-labelledby={`${id}-shop`} className="mt-3" hidden={tab !== 'shop'}>
        {shop}
      </div>
    </div>
  );
}

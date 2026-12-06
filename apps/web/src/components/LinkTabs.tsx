'use client';

import { useId, useState, type ReactNode } from 'react';

/**
 * The page's Links / Shop switch. Both panels are rendered once and only the
 * chosen one is shown, so search engines and screen readers still get every
 * block and switching is instant (no fetch, no remount).
 */
export default function LinkTabs({ links, shop, defaultTab = 'links' }: { links: ReactNode; shop: ReactNode; defaultTab?: 'links' | 'shop' }) {
  const [tab, setTab] = useState<'links' | 'shop'>(defaultTab);
  const id = useId();
  const tabs = [
    { id: 'links' as const, label: 'Links' },
    { id: 'shop' as const, label: 'Shop' },
  ];
  return (
    <div className="lp-tabbed mt-6 w-full">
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
            onClick={() => setTab(t.id)}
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

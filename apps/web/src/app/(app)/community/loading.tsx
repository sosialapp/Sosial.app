'use client';

import { usePathname } from 'next/navigation';
import CommunitySections, { headingSection } from '@/components/CommunitySections';

/**
 * Loading state for a Community route change (inbox ⇄ Auto-replies). The
 * layout keeps the title; this keeps the section pills, already on the tab
 * that was clicked, and only shows placeholders where the content will land.
 * Without it the app-wide skeleton replaced the whole page, title included.
 */
export default function CommunityLoading() {
  const path = usePathname();
  const value = headingSection() ?? (path.startsWith('/community/automations') ? 'auto' : path.startsWith('/community/api') ? 'api' : path.startsWith('/community/payg') ? 'payg' : 'comments');
  return (
    <div className="space-y-3" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading…</span>
      <div className="flex items-center gap-2">
        <CommunitySections value={value} />
      </div>
      <div className="grid gap-5 pt-2 lg:grid-cols-[300px_minmax(0,1fr)]">
        <div className="space-y-2">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-16 animate-pulse rounded-xl bg-line-soft/70" />
          ))}
        </div>
        <div className="h-[420px] animate-pulse rounded-[20px] bg-line-soft/70" />
      </div>
    </div>
  );
}

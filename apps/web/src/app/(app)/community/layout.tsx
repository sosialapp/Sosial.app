import type { ReactNode } from 'react';

/**
 * Shared frame for Community: Comments and Messages (/community) and
 * Auto-replies (/community/automations). The title sits here, not in each
 * page, so it never unmounts when switching between the two routes; only the
 * content below the section pills changes.
 */
export default function CommunityLayout({ children }: { children: ReactNode }) {
  return (
    <div className="w-full pt-3 sm:px-2 sm:pt-4">
      <h1 className="font-display text-2xl font-extrabold tracking-tight sm:text-3xl">Community</h1>
      <p className="mt-0.5 hidden text-sm text-muted sm:block">
        Comments on your posts and your direct messages, in one place.
      </p>
      <div className="mt-3">{children}</div>
    </div>
  );
}

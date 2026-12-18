'use client';

import type { ReactNode } from 'react';
import { usePathname } from 'next/navigation';

/**
 * Shared frame for Community: Comments and Messages (/community),
 * Auto-replies, API and PAYG. The title sits here so it never unmounts when
 * switching routes; only the content below changes.
 */
export default function CommunityLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname() ?? '';
  const isPayg = pathname.startsWith('/community/payg');
  const isApi = pathname.startsWith('/community/api');
  const isAuto = pathname.startsWith('/community/automations');
  const title = isPayg ? 'PAYG API' : isApi ? 'API' : isAuto ? 'Automations' : 'Community';
  const subtitle = isPayg
    ? 'Prepaid wallet, usage and keys.'
    : isApi
      ? 'API keys and MCP connector.'
      : isAuto
        ? 'Replies that run automatically.'
        : 'Comments on your posts and your direct messages, in one place.';

  return (
    <div className="w-full pt-3 sm:px-2 sm:pt-4">
      <h1 className="font-display text-2xl font-extrabold tracking-tight sm:text-3xl">{title}</h1>
      <p className="mt-0.5 hidden text-sm text-muted sm:block">{subtitle}</p>
      <div className="mt-3">{children}</div>
    </div>
  );
}

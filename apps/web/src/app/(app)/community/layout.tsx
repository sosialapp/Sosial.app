'use client';

import { useT } from '@/lib/i18n/client';
import { navMessages } from '@/lib/i18n/nav';
import PageHeader from '@/components/ui/page-header';
import type { ReactNode } from 'react';
import { usePathname } from 'next/navigation';

/**
 * Shared frame for Community: Comments and Messages (/community),
 * Auto-replies and API. The title sits here so it never unmounts when
 * switching routes; only the content below changes.
 */
export default function CommunityLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname() ?? '';
  const nav = useT(navMessages);
  const isApi = pathname.startsWith('/community/api');
  const isAuto = pathname.startsWith('/community/automations');
  const title = isApi ? 'API' : isAuto ? 'Automations' : 'Community';
  const subtitle = isApi
      ? 'API keys and MCP connector.'
      : isAuto
        ? 'Replies that run automatically.'
        : 'Comments on your posts and your direct messages, in one place.';

  return (
    <div className="w-full pt-3 sm:px-2 sm:pt-4 lg:p-0">
      <PageHeader title={nav(isApi ? 'api' : isAuto ? 'auto' : 'inbox')}>
      <h1 className="font-display text-2xl font-extrabold tracking-tight sm:text-3xl">{title}</h1>
      <p className="mt-0.5 hidden text-sm text-muted sm:block">{subtitle}</p>
      </PageHeader>
      <div className="mt-3 lg:mt-0">{children}</div>
    </div>
  );
}

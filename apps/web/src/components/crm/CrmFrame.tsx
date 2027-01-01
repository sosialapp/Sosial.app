'use client';

import type { ReactNode } from 'react';
import PageHeader from '@/components/ui/page-header';
import { useT } from '@/lib/i18n/client';
import { navMessages } from '@/lib/i18n/nav';

/** The title and buttons on top of every CRM page, on computers and phones. */
export default function CrmFrame({ title, actions, children }: {
  title: 'home' | 'chats' | 'leads' | 'customers' | 'whatsapp' | 'replies' | 'waStats' | 'templates' | 'campaigns' | 'apps';
  actions?: ReactNode;
  children: ReactNode;
}) {
  const nav = useT(navMessages);
  const name = title === 'whatsapp' ? 'WhatsApp' : title === 'replies' ? 'Auto replies' : title === 'waStats' ? 'WhatsApp stats' : title === 'templates' ? 'Templates' : title === 'campaigns' ? 'Campaigns' : title === 'apps' ? 'Apps' : nav(title);
  return (
    <div className="w-full pt-3 sm:px-2 sm:pt-4 lg:p-0">
      <PageHeader title={name} actions={actions}>
        <div className="flex min-h-10 items-center gap-2">
          <h1 className="min-w-0 flex-1 truncate font-display text-2xl font-extrabold tracking-tight sm:text-3xl">{name}</h1>
          {actions}
        </div>
      </PageHeader>
      <div className="mt-3 lg:mt-0">{children}</div>
    </div>
  );
}

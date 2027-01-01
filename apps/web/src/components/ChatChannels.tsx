'use client';

/**
 * WhatsApp Business on the Channels page. It gets its own group because it
 * answers people and never publishes a post. Everything else about a number
 * (setup, replies, templates, campaigns) stays on its page in the CRM.
 */

import Link from 'next/link';
import { BrandIcon } from '@/components/BrandIcon';
import { ChevronRight, CircleCheck, TriangleAlert } from '@/components/icons';
import { useMessages, useT } from '@/lib/i18n/client';
import { chatChannelMessages } from '@/lib/i18n/chatChannels';
import { WHATSAPP_LABEL, problemOf, type WhatsappOverview } from '@/lib/whatsapp';

export interface ChatChannelsData {
  /** Null: the plan has no CRM. */
  whatsapp: WhatsappOverview | null;
}

/** Phones: too narrow beside the name, so the button gets its own line. */
const wide = 'block rounded-xl bg-paper px-3 py-2.5 text-center text-[13px] font-bold text-accent-ink';
const action = 'flex min-h-9 shrink-0 items-center gap-1 text-[12px] font-bold text-accent-ink';

export default function ChatChannels({ data, canManage }: { data: ChatChannelsData; canManage: boolean }) {
  const tc = useT(chatChannelMessages);
  const t = useMessages();
  const wa = data.whatsapp;
  const numbers = wa?.numbers ?? [];
  const room = !!wa && (wa.limit === null || wa.used < wa.limit);
  const arrow = <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />;

  return (
    <section aria-labelledby="chat-channels" className="col-span-full grid items-start gap-3 sm:grid-cols-2">
      <h2 id="chat-channels" className="col-span-full mt-4 text-sm font-medium lg:mt-6">{tc('title')}</h2>
      <div className={`overflow-hidden rounded-2xl border bg-card ${numbers.length ? 'border-line' : 'border-dashed border-line lg:!border-transparent'}`}>
        <div className="flex items-center gap-3 p-4">
          <BrandIcon provider="whatsapp" className="h-11 w-11 shrink-0" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-extrabold tracking-tight">{WHATSAPP_LABEL}</span>
            <span className="mt-0.5 block text-xs text-muted">
              {!wa ? tc('ultimate') : !numbers.length && !canManage ? tc('ask') : tc('intro')}
            </span>
          </span>
          {!wa ? (
            <Link href="/billing" className="hidden shrink-0 sm:flex items-center gap-1 rounded-full bg-ink px-2.5 py-1 text-[11px] font-bold text-paper">
              {tc('plans')}<ChevronRight className="h-3 w-3" aria-hidden="true" />
            </Link>
          ) : numbers.length ? (
            <Link href="/crm/whatsapp" className={`${action} max-sm:hidden`}>{tc('open')}{arrow}</Link>
          ) : canManage ? (
            <Link href="/crm/whatsapp?connect=new" className={`${action} max-sm:hidden`}>{t('cnConnect')}{arrow}</Link>
          ) : null}
        </div>
        {!wa || (!numbers.length && canManage) ? (
          <div className="px-4 pb-4 sm:hidden">
            <Link href={wa ? '/crm/whatsapp?connect=new' : '/billing'} className={wide}>{wa ? t('cnConnect') : tc('plans')}</Link>
          </div>
        ) : null}
        {numbers.length ? (
          <div className="space-y-2 px-4 pb-4">
            {numbers.map((n) => {
              const problem = problemOf(n);
              return (
                <div key={n.id} className="rounded-xl bg-surface/60 px-3 py-2">
                  <div className="flex min-h-9 items-center gap-2.5">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-bold">{n.name || n.phone || 'WhatsApp'}</span>
                      {n.name && n.phone ? <span className="block text-xs text-muted tabular-nums">{n.phone}</span> : null}
                    </span>
                    {!problem ? (
                      <CircleCheck className="h-3.5 w-3.5 shrink-0 text-[#2f8f5b]" strokeWidth={2.2} role="img" aria-label="connected" />
                    ) : problem.reconnect && canManage ? (
                      <Link href={`/crm/whatsapp?connect=${n.id}`} className={action}>{t('cnReconnect')}{arrow}</Link>
                    ) : (
                      <TriangleAlert className="h-3.5 w-3.5 shrink-0 text-[#e6a417]" strokeWidth={2.2} aria-hidden="true" />
                    )}
                  </div>
                  {problem ? <p className="pb-1 text-[11px] leading-relaxed text-[#8a6100] dark:text-[#e6a417]">{problem.text}</p> : null}
                </div>
              );
            })}
            <Link href="/crm/whatsapp" className={`${wide} sm:hidden`}>{tc('open')}</Link>
            {canManage && room ? (
              <Link href="/crm/whatsapp?connect=new" className={wide}>+ {tc('more')}</Link>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}

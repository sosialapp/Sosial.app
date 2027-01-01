'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Bot, KeyRound, Mail, MessageCircle } from '@/components/icons';
import SegmentedPills from '@/components/ui/segmented-pills';
import { useT } from '@/lib/i18n/client';
import { fill } from '@/lib/i18n/locales';
import { automationMessages } from '@/lib/i18n/automations';

export type CommunitySection = 'comments' | 'messages' | 'auto' | 'api';

/**
 * The tab a route change is heading to. community/loading.tsx reads it so the
 * pills it draws while the next page loads are already on the clicked tab,
 * instead of flashing back to the old one.
 */
let heading: CommunitySection | null = null;
export const headingSection = () => heading;

const ROUTE: Record<CommunitySection, string> = {
  comments: '/community',
  messages: '/community?tab=messages',
  auto: '/community/automations',
  api: '/community/api',
};

/**
 * Comments / Messages / Automation / API & MCP, one pill row shared by the inbox and the
 * auto-reply editor. Auto-replies is its own section of Community rather than
 * a link tucked into the inbox header, and the inbox keeps its tab in state so
 * the first two switch instantly instead of round-tripping to the server.
 */
export default function CommunitySections({
  value,
  unseen,
  onPick,
}: {
  value: CommunitySection;
  unseen?: { comments: number; messages: number };
  /** Same-page switch; anything not handled here navigates. */
  onPick?: (section: 'comments' | 'messages') => void;
}) {
  const router = useRouter();
  const t = useT(automationMessages);
  // Auto-replies is its own route, so the old page stays up until the new one
  // streams in. Slide the pill the moment it's clicked instead of jumping
  // once the page lands; the next page then mounts already on that tab.
  const [pending, setPending] = useState<CommunitySection | null>(null);
  useEffect(() => {
    setPending(null);
    heading = null;
  }, [value]);
  const shown = pending ?? value;
  const go = (v: CommunitySection) => {
    setPending(v);
    heading = v;
    router.push(ROUTE[v]);
  };
  const tabs: { key: CommunitySection; label: string; Icon: typeof MessageCircle }[] = [
    { key: 'comments', label: t('secComments'), Icon: MessageCircle },
    { key: 'messages', label: t('secMessages'), Icon: Mail },
    { key: 'auto', label: t('secAuto'), Icon: Bot },
    { key: 'api', label: t('secApi'), Icon: KeyRound },
  ];

  // Computers: the menu already has Inbox, Auto-replies and API, so the page
  // only switches between the halves of the one it is on.
  const near: CommunitySection[] = value === 'auto' || value === 'api' ? [] : ['comments', 'messages'];
  const row = (keys: CommunitySection[], wide: boolean) => (
    <SegmentedPills
      tour={value === 'comments' || value === 'messages' ? 'community-tabs' : undefined}
      ariaLabel={t('secAria')}
      role="tablist"
      size={wide ? 'md' : 'lg'}
      value={shown}
      onChange={(v) => {
        if (v === shown) return;
        if (v === 'auto' || v === 'api') {
          go(v);
          return;
        }
        if (onPick) {
          onPick(v);
          return;
        }
        go(v);
      }}
      className={wide ? 'hidden lg:flex' : 'min-w-0 flex-1 sm:flex-none lg:hidden'}
      buttonClassName={wide ? undefined : 'flex-1 sm:flex-none !px-4'}
      options={tabs.filter((x) => keys.includes(x.key)).map(({ key, label, Icon }) => {
        const count = key === 'auto' || key === 'api' ? 0 : (unseen?.[key] ?? 0);
        return {
          value: key,
          title: count > 0 ? fill(t('secNew'), { label, n: count }) : label,
          label: (
            <>
              {wide ? null : <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />}
              <span className="truncate">{label}</span>
              {count > 0 ? (
                <span className="min-w-[18px] shrink-0 rounded-full bg-accent px-1 text-center text-[10px] font-extrabold leading-[18px] text-on-accent">
                  {count > 99 ? '99+' : count}
                </span>
              ) : null}
            </>
          ),
        };
      })}
    />
  );

  return (
    <>
      {row(tabs.map((x) => x.key), false)}
      {near.length ? row(near, true) : null}
    </>
  );
}

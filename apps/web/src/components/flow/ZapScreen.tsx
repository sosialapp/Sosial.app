'use client';

import { useMemo, useState, type ComponentProps } from 'react';
import { ArrowLeft } from 'lucide-react';
import ZapHome, { type ZapView } from '@/components/flow/ZapHome';
import ZapPage from '@/components/zap/ZapPage';
import type { AutoReplyRule, AutoReplySettings } from '@/lib/autoReply';
import { sortFeed } from '@/lib/zap/feed';
import { flowMessages } from '@/lib/i18n/flow';
import { useT } from '@/lib/i18n/client';

type PageProps = ComponentProps<typeof ZapPage>;

/** Zap on computers: the chat and your flows first; activity, report and setup one click away. */
export default function ZapScreen({ page, plan, initialRules, initialSettings, initialChat }: { page: PageProps; plan: string; initialRules: AutoReplyRule[]; initialSettings: AutoReplySettings; initialChat?: string }) {
  const t = useT(flowMessages);
  const [view, setView] = useState<ZapView | null>(page.initialTab && page.initialTab !== 'flows' && page.initialTab !== 'chat' ? page.initialTab : null);
  const waiting = useMemo(() => sortFeed(page.initialActions).waiting.length, [page.initialActions]);
  return (
    <>
      {/* Hidden, not removed: what you typed and switched is still there when you come back. */}
      <div hidden={view !== null}>
        <ZapHome plan={plan} channels={page.channels} initialRules={initialRules} initialSettings={initialSettings} waiting={waiting} initialChat={initialChat} onView={setView} />
      </div>
      {view ? (
        <div className="pt-6">
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setView(null)}>
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            {t('toFlows')}
          </button>
          <ZapPage key={view} {...page} initialTab={view} onFlows={() => setView(null)} />
        </div>
      ) : null}
    </>
  );
}

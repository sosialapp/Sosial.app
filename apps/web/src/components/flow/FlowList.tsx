'use client';

import { ChevronRight, X, Zap } from 'lucide-react';
import ChannelAvatar from '@/components/ChannelAvatar';
import { postsLabel } from '@/components/flow/FlowCanvas';
import type { Flows } from '@/components/flow/useFlows';
import { Switch } from '@/components/ui/switch';
import { channelAvatar } from '@/lib/channelAvatar';
import type { AutoReplyChannel, AutoReplyRule } from '@/lib/autoReply';
import { autoName, stepText, thenSteps } from '@/lib/flow/model';
import { flowMessages } from '@/lib/i18n/flow';
import { useT } from '@/lib/i18n/client';

/** Every flow as one line: where, which words, what goes out, on or off. */
export default function FlowList({ flows, channels, canEdit, onOpen }: { flows: Flows; channels: AutoReplyChannel[]; canEdit: boolean; onOpen: (r: AutoReplyRule) => void }) {
  const t = useT(flowMessages);
  return (
    <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-card">
      {flows.rules.map((r) => {
        const ch = channels.find((c) => c.id === r.channel_id) ?? null;
        const posts = postsLabel(t, r, false);
        const name = r.name || autoName(r);
        const testing = r.enabled && r.dry_run;
        return (
          <li key={r.id} className="group relative flex items-center gap-4 px-4 py-3.5 transition hover:bg-surface/50">
            <button type="button" className="absolute inset-0" aria-label={name} onClick={() => onOpen(r)} />
            {ch ? (
              <ChannelAvatar provider={ch.provider} avatar={channelAvatar(ch.metadata)} size={36} />
            ) : (
              <span className="flow-icon !h-9 !w-9"><Zap className="h-4 w-4" aria-hidden="true" /></span>
            )}
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-2 truncate text-sm font-semibold text-ink">
                <span className="truncate">{name}</span>
                {testing ? <span className="shrink-0 rounded-full bg-surface px-2 py-0.5 text-xs font-normal text-soft">{t('test')}</span> : null}
              </p>
              <p className="mt-0.5 truncate text-[13px] text-muted">
                {r.keywords.slice(0, 4).join(', ')}
                {' → '}
                {stepText(r, thenSteps(r)[0]).text}
              </p>
            </div>
            <span className="hidden shrink-0 text-[13px] text-muted xl:block">{posts ?? t('messages')}</span>
            <Switch className="relative" on={r.enabled && !r.dry_run} disabled={!canEdit} label={name} onChange={(on) => void flows.setOn(r, on)} />
            <ChevronRight className="h-4 w-4 shrink-0 text-faint transition group-hover:text-ink" aria-hidden="true" />
          </li>
        );
      })}
    </ul>
  );
}

/** Why nothing goes out although flows are on, and what went wrong last. */
export function FlowNotes({ flows, canEdit }: { flows: Flows; canEdit: boolean }) {
  const t = useT(flowMessages);
  const { paused, dry_run } = flows.settings;
  return (
    <>
      {flows.err ? (
        <p role="alert" className="mb-4 flex items-center gap-3 rounded-2xl bg-[#FDEBEC] px-4 py-3 text-sm font-semibold text-[#9F2F2D] dark:bg-[#2c1b1b] dark:text-[#f2a8a8]">
          <span className="flex-1">{flows.err}</span>
          <button type="button" aria-label={t('done')} onClick={() => flows.setErr(null)}><X className="h-4 w-4" aria-hidden="true" /></button>
        </p>
      ) : null}
      {(paused || dry_run) && flows.rules.length ? (
        <p className="mb-4 flex items-center gap-3 rounded-2xl bg-surface px-4 py-2.5 text-[13px] text-soft">
          <span className="flex-1">{t(paused ? 'pausedNote' : 'testNote')}</span>
          {canEdit ? (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void flows.saveSettings({ paused: false, dry_run: false })}>{t('switchOn')}</button>
          ) : null}
        </p>
      ) : null}
    </>
  );
}

/** "Price is on." after a save, for a few seconds. */
export function FlowToast({ text }: { text: string | null }) {
  return text ? (
    <p role="status" className="flow-bubble fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-full bg-ink px-5 py-2.5 text-sm font-semibold text-paper shadow-lg">{text}</p>
  ) : null;
}

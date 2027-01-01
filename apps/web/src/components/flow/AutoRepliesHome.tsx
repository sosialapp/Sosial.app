'use client';

import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { MessageCircle, Plus, RefreshCw } from 'lucide-react';
import { BrandIcon, type BrandProvider } from '@/components/BrandIcon';
import CommunitySections from '@/components/CommunitySections';
import FlowBuilder from '@/components/flow/FlowBuilder';
import FlowList, { FlowNotes, FlowToast } from '@/components/flow/FlowList';
import { useFlows } from '@/components/flow/useFlows';
import SegmentedPills from '@/components/ui/segmented-pills';
import { Switch } from '@/components/ui/switch';
import {
  AUTO_REPLY_LIMITS,
  DEFAULT_RULE,
  FREE_AUTO_REPLY,
  autoReplyTier,
  type AutoReplyChannel,
  type AutoReplyEventRow,
  type AutoReplyRule,
  type AutoReplySettings,
  type RuleValues,
} from '@/lib/autoReply';
import { autoName, setChannel, triggersFor } from '@/lib/flow/model';
import { automationMessages } from '@/lib/i18n/automations';
import { flowMessages } from '@/lib/i18n/flow';
import { useLocale, useT } from '@/lib/i18n/client';
import { fill } from '@/lib/i18n/locales';

type View = 'flows' | 'ai' | 'log';
const STARTERS = ['Price', 'Link', 'Welcome'] as const;

/** Auto-replies on computers: a list, a picture to edit one, and what went out. */
export default function AutoRepliesHome({
  plan,
  dailyCap,
  canEdit,
  initialSettings,
  initialRules,
  channels,
  initialEvents,
  aiWaiting,
  ai,
}: {
  plan: string;
  /** null = unlimited */
  dailyCap: number | null;
  canEdit: boolean;
  initialSettings: AutoReplySettings;
  initialRules: AutoReplyRule[];
  channels: AutoReplyChannel[];
  initialEvents: AutoReplyEventRow[];
  aiWaiting: number;
  ai: ReactNode;
}) {
  const t = useT(flowMessages);
  const ta = useT(automationMessages);
  const flows = useFlows(initialRules, initialSettings);
  const { rules, settings } = flows;
  const [view, setView] = useState<View>('flows');
  const [open, setOpen] = useState<{ id: string | null; rule: RuleValues } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(id);
  }, [toast]);

  const minDelay = AUTO_REPLY_LIMITS[autoReplyTier(plan)].minDelaySeconds;
  const full = plan === 'free' && rules.length >= FREE_AUTO_REPLY.rules;
  const create = (seed: Partial<RuleValues> = {}) => {
    const blank: RuleValues = { ...DEFAULT_RULE, dry_run: false, delay_seconds: Math.max(DEFAULT_RULE.delay_seconds, minDelay), ...seed };
    // The first channel that can do this job is almost always the one meant.
    const first = channels.find((c) => triggersFor(c.provider).includes(blank.scope));
    setOpen({ id: null, rule: first ? setChannel(blank, first) : blank });
  };
  const starter = (k: (typeof STARTERS)[number]) =>
    create({
      name: ta(`tpl${k}Name`),
      keywords: ta(`tpl${k}Keywords`).split(/[,、，]/).map((x) => x.trim()).filter(Boolean),
      reply_text: ta(`tpl${k}Reply`),
      ...(k === 'Welcome' ? { scope: 'messages' as const, first_reply_only: true } : {}),
    });

  if (open) {
    return (
      <FlowBuilder
        initial={open.rule}
        saved={!!open.id}
        channels={channels}
        minDelay={minDelay}
        canEdit={canEdit}
        firstStep={open.id ? null : open.rule.channel_id && open.rule.keywords.length ? 'reply' : 'when'}
        onBack={() => setOpen(null)}
        onSave={async (rule, live) => {
          const problem = await flows.save(open.id, rule);
          if (problem) return problem;
          setOpen(null);
          setToast(live ? fill(t('isOn'), { name: rule.name || autoName(rule) }) : t('saved'));
          return null;
        }}
        onDelete={open.id ? async () => { if (await flows.remove(open.id!)) setOpen(null); } : undefined}
      />
    );
  }

  return (
    <div>
      <CommunitySections value="auto" />
      <div className="mb-4 flex min-h-9 items-center gap-3">
        <SegmentedPills
          tour="replies-tabs"
          ariaLabel={t('tabFlows')}
          role="tablist"
          className="w-fit"
          value={view}
          onChange={setView}
          options={[
            { value: 'flows', label: t('tabFlows') },
            { value: 'ai', label: aiWaiting ? `${t('tabAi')} ${aiWaiting}` : t('tabAi') },
            { value: 'log', label: t('tabLog') },
          ]}
        />
        <span className="ml-auto" />
        {canEdit && rules.length ? (
          <>
            <span className="flex items-center gap-3" data-tour="replies-switch">
              <span className="text-[13px] text-muted">{t('repliesOn')}</span>
              <Switch on={!settings.paused} label={t('repliesOn')} onChange={(on) => void flows.saveSettings({ paused: !on })} />
            </span>
            <button type="button" className="btn btn-bolt btn-sm ml-2" disabled={full} onClick={() => create()} data-tour="replies-new">
              <Plus className="h-4 w-4" aria-hidden="true" />
              {t('new')}
            </button>
          </>
        ) : null}
      </div>
      <FlowNotes flows={flows} canEdit={canEdit} />

      {view === 'ai' ? ai : view === 'log' ? (
        <FlowLog initial={initialEvents} rules={rules} channels={channels} />
      ) : (
        <>
          {rules.length ? (
            <FlowList flows={flows} channels={channels} canEdit={canEdit} onOpen={(r) => setOpen({ id: r.id, rule: r })} />
          ) : (
            <div className="rounded-2xl border border-line bg-card px-6 py-12 text-center">
              <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-accent text-on-accent"><MessageCircle className="h-5 w-5" aria-hidden="true" /></span>
              <h2 className="mt-4 text-lg font-semibold">{t('empty')}</h2>
              <p className="mx-auto mt-1 max-w-md text-sm text-muted">{t('emptySub')}</p>
              {canEdit ? (
                <>
                  <button type="button" className="btn btn-bolt mt-5" onClick={() => create()} data-tour="replies-new">
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    {t('new')}
                  </button>
                  <p className="mt-7 text-[13px] text-muted">{t('orStart')}</p>
                  <div className="mt-2.5 flex flex-wrap justify-center gap-2">
                    {STARTERS.map((k) => (
                      <button key={k} type="button" className="btn btn-ghost btn-sm" onClick={() => starter(k)}>{ta(`tpl${k}Name`)}</button>
                    ))}
                  </div>
                </>
              ) : null}
            </div>
          )}
          {plan === 'free' ? (
            <p className="mt-3 text-[13px] text-muted">
              {fill(ta('freeNote'), {
                rules: FREE_AUTO_REPLY.rules,
                day: dailyCap === null ? '∞' : dailyCap.toLocaleString(),
                min: FREE_AUTO_REPLY.minDelaySeconds / 60,
                paidDay: AUTO_REPLY_LIMITS.solo.dailyReplies.toLocaleString(),
              })}{' '}
              <Link href="/billing" className="font-semibold text-ink underline">{ta('seePlans')}</Link>
            </p>
          ) : null}
        </>
      )}
      <FlowToast text={toast} />
    </div>
  );
}

/** What went out, and why something did not. */
function FlowLog({ initial, rules, channels }: { initial: AutoReplyEventRow[]; rules: AutoReplyRule[]; channels: AutoReplyChannel[] }) {
  const t = useT(flowMessages);
  const ta = useT(automationMessages);
  const locale = useLocale();
  const [events, setEvents] = useState(initial);
  const [show, setShow] = useState<'all' | 'sent' | 'not'>('all');
  const [busy, setBusy] = useState(false);
  const refresh = async () => {
    setBusy(true);
    const res = await fetch('/api/automations/events?limit=60').catch(() => null);
    const json = (await res?.json().catch(() => null)) as { events?: AutoReplyEventRow[] } | null;
    if (json?.events) setEvents(json.events);
    setBusy(false);
  };
  const when = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const list = events.filter((e) => show === 'all' || (show === 'sent' ? e.status === 'sent' : ['skipped', 'failed', 'canceled'].includes(e.status)));
  return (
    <section>
      <div className="mb-3 flex items-center gap-2">
        <SegmentedPills ariaLabel={t('tabLog')} size="sm" className="w-fit" value={show} onChange={setShow} options={[{ value: 'all', label: t('logAll') }, { value: 'sent', label: t('logSent') }, { value: 'not', label: t('logNot') }]} />
        <button type="button" className="icon-btn" disabled={busy} aria-label={ta('refreshActivity')} title={ta('refreshActivity')} onClick={() => void refresh()}>
          <RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" />
        </button>
      </div>
      {list.length ? (
        <ul className="divide-y divide-line rounded-2xl border border-line bg-card">
          {list.map((e) => {
            const ch = channels.find((c) => c.id === e.channel_id);
            const rule = rules.find((r) => r.id === e.rule_id);
            return (
              <li key={e.id} className="flex gap-3 px-4 py-3">
                <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center">{ch ? <BrandIcon provider={ch.provider as BrandProvider} className="h-4.5 w-4.5" /> : <MessageCircle className="h-4 w-4 text-muted" aria-hidden="true" />}</span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm text-ink">{e.target_preview || ta(e.target_kind === 'comment' ? 'kindComment' : 'kindDm')}</p>
                  {e.reply_text && (e.status === 'sent' || e.status === 'queued') ? <p className="mt-0.5 truncate text-[13px] text-soft">↳ {e.reply_text}</p> : null}
                  {e.reason ? <p className="mt-0.5 text-[13px] text-muted">{e.reason}</p> : null}
                </div>
                <div className="shrink-0 text-right text-xs text-muted">
                  <p className={e.status === 'sent' ? 'font-semibold text-[#2E7D4F] dark:text-[#8fd0a0]' : e.status === 'failed' ? 'font-semibold text-[#9F2F2D] dark:text-[#f2a8a8]' : ''}>{ta(`status_${e.status}`)}</p>
                  <p className="mt-0.5" suppressHydrationWarning>{when.format(new Date(e.sent_at ?? e.created_at))}</p>
                  <p className="mt-0.5 max-w-40 truncate">{rule?.name ?? ta('deletedRule')}</p>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="rounded-2xl border border-line bg-card px-6 py-12 text-center text-sm text-muted">{t('logEmpty')}</p>
      )}
    </section>
  );
}

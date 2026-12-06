'use client';

/**
 * Inbox copilot (p203): the AI reply switches and the draft queue, above the
 * keyword rules on Community → Automation.
 *
 * The worker writes a draft for every comment or DM no keyword rule answered
 * (apps/worker/src/aiReply.ts). In Draft mode each one waits here; in Auto
 * mode only the ones the AI escalated, or that a guardrail held back, do.
 * Sending goes through the same reply_comment / send_message jobs as the
 * inbox, and the list refreshes itself while something is on its way.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, LoaderCircle, Mail, MessageCircle, RefreshCw, Send, ShieldAlert, Sparkles, X } from '@/components/icons';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import SegmentedPills from '@/components/ui/segmented-pills';
import { BrandIcon, type BrandProvider } from '@/components/BrandIcon';
import { replyLimit } from '@/lib/autoReply';
import { agoLabel } from '@/lib/aiHistory';
import {
  AI_DAILY_CAP_MAX,
  AI_INSTRUCTIONS_MAX,
  draftIsOpen,
  type AiReplyDraft,
  type AiReplyMode,
  type AiReplySettings,
} from '@/lib/aiReplies';
import { useLocale, useT } from '@/lib/i18n/client';
import { fill } from '@/lib/i18n/locales';
import { aiReplyMessages } from '@/lib/i18n/aiReplies';

type Tab = 'queue' | 'sent';

export default function AiRepliesPanel({
  canEdit,
  ownKey,
  initialSettings,
  initialDrafts,
}: {
  canEdit: boolean;
  /** Self-hosted with the workspace's own AI key: no credits are used. */
  ownKey: boolean;
  initialSettings: AiReplySettings;
  initialDrafts: AiReplyDraft[];
}) {
  const t = useT(aiReplyMessages);
  const locale = useLocale();
  const [settings, setSettings] = useState(initialSettings);
  const [instructions, setInstructions] = useState(initialSettings.instructions);
  const [cap, setCap] = useState(String(initialSettings.daily_cap));
  const [drafts, setDrafts] = useState(initialDrafts);
  const [tab, setTab] = useState<Tab>('queue');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const queue = useMemo(() => drafts.filter((d) => d.status !== 'sent'), [drafts]);
  const sent = useMemo(() => drafts.filter((d) => d.status === 'sent'), [drafts]);
  const waiting = queue.filter((d) => draftIsOpen(d.status)).length;
  const inFlight = queue.some((d) => d.status === 'sending' || d.status === 'generating');

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/ai-replies/drafts', { cache: 'no-store' });
      const body = (await res.json().catch(() => ({}))) as { drafts?: AiReplyDraft[]; error?: string };
      if (res.ok && body.drafts) setDrafts(body.drafts);
      else if (body.error) setErr(body.error);
    } catch {
      setErr(t('errServer'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  // While a reply is being written or sent, look again every few seconds.
  useEffect(() => {
    if (!inFlight) return;
    const id = window.setTimeout(refresh, 5000);
    return () => window.clearTimeout(id);
  }, [inFlight, drafts, refresh]);

  useEffect(() => {
    if (!notice) return;
    const id = window.setTimeout(() => setNotice(null), 2500);
    return () => window.clearTimeout(id);
  }, [notice]);

  async function save(patch: Partial<Omit<AiReplySettings, 'workspace_id'>>, confirm = false) {
    if (!canEdit) return;
    setBusy(true);
    setErr(null);
    const before = settings;
    setSettings((s) => ({ ...s, ...patch }));
    try {
      const res = await fetch('/api/ai-replies/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const body = (await res.json().catch(() => ({}))) as { settings?: AiReplySettings; error?: string };
      if (!res.ok || !body.settings) {
        setSettings(before);
        setErr(body.error ?? t('errServer'));
        return;
      }
      setSettings(body.settings);
      if (confirm) setNotice(t('saved'));
    } catch {
      setSettings(before);
      setErr(t('errServer'));
    } finally {
      setBusy(false);
    }
  }

  async function act(id: string, action: 'send' | 'dismiss', text?: string) {
    setErr(null);
    try {
      const res = await fetch('/api/ai-replies/drafts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, action, text }),
      });
      const body = (await res.json().catch(() => ({}))) as { draft?: AiReplyDraft; error?: string };
      if (!res.ok || !body.draft) {
        setErr(body.error ?? t('errServer'));
        if (res.status === 409 || res.status === 404) void refresh();
        return false;
      }
      const next = body.draft;
      setDrafts((list) =>
        next.status === 'dismissed' ? list.filter((d) => d.id !== id) : list.map((d) => (d.id === id ? next : d)),
      );
      return true;
    } catch {
      setErr(t('errServer'));
      return false;
    }
  }

  const instructionsDirty = instructions.trim() !== settings.instructions;
  const capNumber = Number(cap);
  const capValid = Number.isInteger(capNumber) && capNumber >= 1 && capNumber <= AI_DAILY_CAP_MAX;
  const capDirty = capValid && capNumber !== settings.daily_cap;

  return (
    <section aria-labelledby="ai-replies-title" className="rounded-2xl border border-line bg-card">
      {/* ---------------------------------------------------- header --- */}
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2 px-4 pt-4">
        <div className="min-w-0 flex-1">
          <h2 id="ai-replies-title" className="flex items-center gap-2 text-[15px] font-extrabold tracking-tight">
            <Sparkles className="h-4 w-4 text-accent" aria-hidden="true" />
            {t('title')}
            {waiting ? <Badge variant="accent" className="tabular-nums">{waiting}</Badge> : null}
          </h2>
          <p className="mt-1 max-w-2xl text-xs text-muted">{t('subtitle')}</p>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-xs font-semibold" aria-hidden="true">{t('on')}</span>
          <Toggle on={settings.enabled} disabled={!canEdit || busy} label={t('on')} onToggle={() => save({ enabled: !settings.enabled })} />
        </div>
      </div>

      {/* -------------------------------------------------- settings --- */}
      <div className={`space-y-3 px-4 pb-4 pt-3 ${settings.enabled ? '' : 'opacity-60'}`}>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
          <SegmentedPills<AiReplyMode>
            ariaLabel={t('modeAria')}
            className="w-fit"
            trackClassName="!h-8"
            value={settings.mode}
            onChange={(v) => {
              if (v !== settings.mode) void save({ mode: v });
            }}
            options={[
              { value: 'draft', label: t('modeDraft'), disabled: !canEdit || busy },
              { value: 'auto', label: t('modeAuto'), disabled: !canEdit || busy },
            ]}
          />
          <label className="flex items-center gap-2 text-xs font-semibold">
            <input
              type="checkbox"
              className="h-4 w-4"
              checked={settings.comments}
              disabled={!canEdit || busy}
              onChange={() => save({ comments: !settings.comments })}
            />
            <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" /> {t('comments')}
          </label>
          <label className="flex items-center gap-2 text-xs font-semibold">
            <input
              type="checkbox"
              className="h-4 w-4"
              checked={settings.messages}
              disabled={!canEdit || busy}
              onChange={() => save({ messages: !settings.messages })}
            />
            <Mail className="h-3.5 w-3.5" aria-hidden="true" /> {t('messages')}
          </label>
          {/* Caps AI drafts written per day in both modes (each is an AI call). */}
          <label className="flex items-center gap-2 text-xs font-semibold">
            {t('dailyCap')}
            <input
              type="number"
              inputMode="numeric"
              min={1}
              max={AI_DAILY_CAP_MAX}
              className="field !h-8 !w-20 !px-2 !py-0 !text-center !text-xs tabular-nums"
              value={cap}
              disabled={!canEdit || busy}
              onChange={(e) => setCap(e.target.value)}
              onBlur={() => {
                if (capDirty) void save({ daily_cap: capNumber }, true);
                else if (!capValid) setCap(String(settings.daily_cap));
              }}
            />
          </label>
        </div>

        <p className="text-xs text-muted">
          {fill(t(settings.mode === 'auto' ? 'modeAutoHint' : 'modeDraftHint'), { cap: settings.daily_cap })}{' '}
          {ownKey ? t('ownKey') : t('credits')}
        </p>

        <label className="block">
          <span className="mb-1 block text-xs font-bold">{t('instructions')}</span>
          <textarea
            className="field min-h-[64px] resize-y text-sm"
            rows={2}
            maxLength={AI_INSTRUCTIONS_MAX}
            value={instructions}
            disabled={!canEdit}
            placeholder={t('instructionsPh')}
            onChange={(e) => setInstructions(e.target.value)}
          />
        </label>
        <div className="flex flex-wrap items-center gap-3">
          {canEdit ? (
            <Button
              size="sm"
              variant="primary"
              disabled={busy || !instructionsDirty}
              onClick={() => save({ instructions: instructions.trim() }, true)}
            >
              {busy ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
              {t('save')}
            </Button>
          ) : (
            <span className="text-xs text-muted">{t('readOnly')}</span>
          )}
          {notice ? (
            <span role="status" className="flex items-center gap-1 text-xs font-semibold text-[#346538] dark:text-[#8fd0a0]">
              <Check className="h-3.5 w-3.5" aria-hidden="true" /> {notice}
            </span>
          ) : null}
          {instructions.length > AI_INSTRUCTIONS_MAX - 200 ? (
            <span className="ml-auto text-xs tabular-nums text-faint">
              {instructions.length}/{AI_INSTRUCTIONS_MAX}
            </span>
          ) : null}
        </div>

        {err ? (
          <div
            role="alert"
            className="flex items-start gap-3 rounded-2xl bg-[#FDEBEC] px-4 py-3 text-sm font-semibold text-[#9F2F2D] dark:bg-[#2c1b1b] dark:text-[#f2a8a8]"
          >
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="flex-1">{err}</span>
            <button type="button" aria-label="Close" onClick={() => setErr(null)}>
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        ) : null}
      </div>

      {/* ----------------------------------------------------- queue --- */}
      <div className="border-t border-line-soft px-4 py-3">
        <div className="flex items-center justify-between gap-3">
          <SegmentedPills<Tab>
            ariaLabel={t('title')}
            role="tablist"
            className="w-fit"
            trackClassName="!h-8"
            value={tab}
            onChange={setTab}
            options={[
              { value: 'queue', label: `${t('queue')}${waiting ? ` ${waiting}` : ''}` },
              { value: 'sent', label: t('sentTab') },
            ]}
          />
          <Button variant="ghost" className="!h-8 !w-8 !p-0" aria-label={t('refresh')} onClick={refresh} disabled={loading}>
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          </Button>
        </div>

        <div className="mt-3 space-y-3">
          {tab === 'queue' ? (
            queue.length ? (
              queue.map((d) => <DraftCard key={d.id} draft={d} locale={locale} t={t} onAct={act} />)
            ) : (
              <p className="py-6 text-center text-sm text-muted">{settings.enabled ? t('empty') : t('emptyOff')}</p>
            )
          ) : sent.length ? (
            sent.map((d) => <DraftCard key={d.id} draft={d} locale={locale} t={t} onAct={act} />)
          ) : (
            <p className="py-6 text-center text-sm text-muted">{t('emptySent')}</p>
          )}
        </div>
      </div>
    </section>
  );
}

const STATUS_VARIANT: Record<string, 'default' | 'accent' | 'success' | 'danger' | 'outline'> = {
  pending: 'accent',
  needs_human: 'danger',
  failed: 'danger',
  sending: 'outline',
  generating: 'outline',
  sent: 'success',
};

function DraftCard({
  draft,
  locale,
  t,
  onAct,
}: {
  draft: AiReplyDraft;
  locale: string;
  t: (key: string) => string;
  onAct: (id: string, action: 'send' | 'dismiss', text?: string) => Promise<boolean>;
}) {
  const [text, setText] = useState(draft.draft_text);
  const [working, setWorking] = useState<null | 'send' | 'dismiss'>(null);
  useEffect(() => setText(draft.draft_text), [draft.draft_text]);

  const open = draftIsOpen(draft.status);
  const limit = Math.min(replyLimit(draft.target_kind, draft.platform), 2000);
  const over = text.trim().length - limit;
  const name = draft.author_name || t('someone');

  async function run(action: 'send' | 'dismiss') {
    setWorking(action);
    await onAct(draft.id, action, action === 'send' ? text.trim() : undefined);
    setWorking(null);
  }

  return (
    <article className="rounded-2xl border border-line-soft bg-paper p-3">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <BrandIcon provider={draft.platform as BrandProvider} className="h-4 w-4" />
        <span className="font-bold">{name}</span>
        <Badge variant="outline">{draft.target_kind === 'comment' ? t('kindComment') : t('kindDm')}</Badge>
        <Badge variant={STATUS_VARIANT[draft.status] ?? 'default'}>
          {draft.status === 'sending' || draft.status === 'generating' ? (
            <LoaderCircle className="mr-1 h-3 w-3 animate-spin" aria-hidden="true" />
          ) : null}
          {t(`st_${draft.status}`)}
        </Badge>
        {draft.auto ? <Badge variant="default">{t('autoSent')}</Badge> : null}
        {/* Relative time differs between the server render and the browser. */}
        <span className="ml-auto text-faint" suppressHydrationWarning>
          {agoLabel(Date.parse(draft.sent_at ?? draft.created_at), locale)}
        </span>
      </div>

      {draft.target_preview ? (
        <p className="mt-2 whitespace-pre-wrap break-words rounded-xl bg-surface px-3 py-2 text-sm">{draft.target_preview}</p>
      ) : null}
      {draft.reason && draft.status !== 'sent' ? <p className="mt-2 text-xs text-muted">{draft.reason}</p> : null}

      {open ? (
        <>
          <textarea
            className="field mt-2 min-h-[72px] resize-y text-sm"
            rows={3}
            aria-label={fill(t('replyAria'), { name })}
            placeholder={t('writeOwn')}
            value={text}
            disabled={working !== null}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button size="sm" variant="primary" disabled={working !== null || !text.trim() || over > 0} onClick={() => run('send')}>
              {working === 'send' ? (
                <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {t('send')}
            </Button>
            <Button size="sm" variant="ghost" disabled={working !== null} onClick={() => run('dismiss')}>
              {t('dismiss')}
            </Button>
            <span className={`ml-auto text-xs tabular-nums ${over > 0 ? 'font-bold text-[#9F2F2D] dark:text-[#f2a8a8]' : 'text-faint'}`}>
              {over > 0 ? fill(t('overLimit'), { n: over }) : `${text.trim().length}/${limit}`}
            </span>
          </div>
        </>
      ) : draft.draft_text ? (
        <p className="mt-2 whitespace-pre-wrap break-words border-l-2 border-accent pl-3 text-sm">{draft.draft_text}</p>
      ) : null}
    </article>
  );
}

function Toggle({ on, disabled, label, onToggle }: { on: boolean; disabled?: boolean; label: string; onToggle: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={onToggle}
      className={`relative h-[22px] w-[38px] shrink-0 rounded-full transition-colors disabled:opacity-50 ${on ? 'bg-accent' : 'bg-line'}`}
    >
      <span className={`absolute top-[2px] h-[18px] w-[18px] rounded-full bg-white shadow transition-all ${on ? 'left-[18px]' : 'left-[2px]'}`} />
    </button>
  );
}

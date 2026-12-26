'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowUp, ChevronLeft, ChevronRight, LoaderCircle, MoreHorizontal, Sparkles, Zap } from 'lucide-react';
import FlowBuilder from '@/components/flow/FlowBuilder';
import FlowList, { FlowNotes, FlowToast } from '@/components/flow/FlowList';
import { useFlows } from '@/components/flow/useFlows';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { AUTO_REPLY_LIMITS, DEFAULT_RULE, autoReplyTier, type AutoReplyChannel, type AutoReplyRule, type AutoReplySettings, type RuleValues } from '@/lib/autoReply';
import { autoName, stepText, thenSteps } from '@/lib/flow/model';
import type { RuleCard } from '@/lib/zap/ruleCards';
import { flowMessages } from '@/lib/i18n/flow';
import { useT } from '@/lib/i18n/client';
import { fill } from '@/lib/i18n/locales';

export type ZapView = 'chat' | 'activity' | 'report' | 'setup';
type Draft = { id: string; card: RuleCard };
type Answer = { cards?: RuleCard[]; ids?: string[]; question?: string; dropped?: string[]; error?: string };

/**
 * Zap on computers: say what you want, look at the flow Zap built, try it,
 * turn it on. Everything else Zap does is behind the small menu.
 */
export default function ZapHome({
  plan,
  channels,
  initialRules,
  initialSettings,
  waiting,
  onView,
}: {
  plan: string;
  channels: AutoReplyChannel[];
  initialRules: AutoReplyRule[];
  initialSettings: AutoReplySettings;
  waiting: number;
  onView: (v: ZapView) => void;
}) {
  const t = useT(flowMessages);
  const flows = useFlows(initialRules, initialSettings);
  const minDelay = AUTO_REPLY_LIMITS[autoReplyTier(plan)].minDelaySeconds;
  const [text, setText] = useState('');
  /** What was asked so far, so an answer or a change builds on it. */
  const asked = useRef('');
  const [busy, setBusy] = useState(false);
  const [question, setQuestion] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [at, setAt] = useState(0);
  const [open, setOpen] = useState<{ id: string | null; rule: RuleValues } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(id);
  }, [toast]);

  const drop = (ids: string[]) => {
    void Promise.all(
      ids.map((id) => fetch('/api/zap/actions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, do: 'dismiss' }) }).catch(() => null)),
    ).then(() => window.dispatchEvent(new Event('sosial:zap-changed')));
  };

  /** Ask Zap; its drafts replace the ones on screen. Returns what came back. */
  const ask = async (request: string): Promise<'flow' | 'question' | 'nothing'> => {
    setBusy(true);
    setQuestion(null);
    setProblem(null);
    let r: Answer;
    try {
      const res = await fetch('/api/zap/automation', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: request.slice(-1500) }) });
      r = (await res.json()) as Answer;
      if (!res.ok && !r.error) r = { error: t('failed') };
    } catch {
      r = { error: t('failed') };
    }
    setBusy(false);
    const next = (r.cards ?? []).flatMap((card, i) => (r.ids?.[i] ? [{ id: r.ids[i], card }] : []));
    if (r.question) setQuestion(r.question);
    if (!next.length) {
      asked.current = request;
      if (!r.question) setProblem(r.error || r.dropped?.[0] || t('failed'));
      return r.question ? 'question' : 'nothing';
    }
    drop(drafts.map((d) => d.id));
    asked.current = request;
    setDrafts(next);
    setAt(0);
    window.scrollTo({ top: 0 });
    return 'flow';
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const say = text.trim();
    if (!say || busy) return;
    const got = await ask(question ? `${asked.current}\n${question}\n${say}` : say);
    // Kept only when it went wrong, so it can be sent again.
    if (got !== 'nothing') setText('');
  };

  const leave = () => {
    drop(drafts.map((d) => d.id));
    setDrafts([]);
    setQuestion(null);
    setProblem(null);
    asked.current = '';
  };

  const draft = drafts[at];
  if (draft) {
    const next = (saved: string) => {
      const rest = drafts.filter((d) => d.id !== saved);
      setDrafts(rest);
      setAt((i) => Math.min(i, Math.max(0, rest.length - 1)));
      if (!rest.length) {
        asked.current = '';
        setQuestion(null);
      }
    };
    return (
      <div className="pt-8">
        {drafts.length > 1 ? (
          <div className="mb-3 flex items-center gap-1 text-[13px] text-muted">
            <button type="button" className="icon-btn" disabled={!at} aria-label={t('back')} onClick={() => setAt(at - 1)}><ChevronLeft className="h-4 w-4" aria-hidden="true" /></button>
            {fill(t('of'), { n: at + 1, total: drafts.length })}
            <button type="button" className="icon-btn" disabled={at === drafts.length - 1} aria-label={t('next')} onClick={() => setAt(at + 1)}><ChevronRight className="h-4 w-4" aria-hidden="true" /></button>
          </div>
        ) : null}
        <FlowBuilder
          key={draft.id}
          initial={draft.card.rule}
          saved={false}
          channels={channels}
          minDelay={minDelay}
          canEdit={!busy}
          choosePosts={draft.card.posts === 'choose'}
          onBack={leave}
          onSave={async (rule) => {
            try {
              const res = await fetch('/api/zap/actions', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: draft.id, do: 'approve', rule, live: true }),
              });
              const r = (await res.json().catch(() => ({}))) as { rule?: AutoReplyRule; error?: string };
              if (!res.ok || !r.rule) return r.error || t('failed');
              flows.put(r.rule);
              window.dispatchEvent(new Event('sosial:zap-changed'));
              setToast(fill(t('isOn'), { name: r.rule.name || autoName(r.rule) }));
              next(draft.id);
              return null;
            } catch {
              return t('failed');
            }
          }}
          under={(rule) => (
            <ChangeBox
              busy={busy}
              note={question ?? problem}
              onAsk={(say) => {
                // Send the flow as it is now, so hand edits are not lost.
                const now = [
                  `Words: ${rule.keywords.join(', ')}`,
                  ...thenSteps(rule).map((s) => `${s === 'dm' ? 'Private message' : 'Reply'}: ${stepText(rule, s).text}`),
                ].join('\n');
                return ask(`${asked.current.slice(0, 700)}\n${now.slice(0, 500)}\nChange: ${say.slice(0, 250)}`);
              }}
            />
          )}
        />
        <FlowToast text={toast} />
      </div>
    );
  }

  if (open) {
    return (
      <div className="pt-8">
        <FlowBuilder
          initial={open.rule}
          saved={!!open.id}
          channels={channels}
          minDelay={minDelay}
          canEdit
          firstStep={open.id ? null : 'when'}
          onBack={() => setOpen(null)}
          onSave={async (rule, live) => {
            const wrong = await flows.save(open.id, rule);
            if (wrong) return wrong;
            setOpen(null);
            setToast(live ? fill(t('isOn'), { name: rule.name || autoName(rule) }) : t('saved'));
            return null;
          }}
          onDelete={open.id ? async () => { if (await flows.remove(open.id!)) setOpen(null); } : undefined}
        />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl pt-6">
      <div className="flex justify-end">
        <Popover open={menu} onOpenChange={setMenu}>
          <PopoverTrigger className="icon-btn relative" aria-label={t('menu')} title={t('menu')}>
            <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
            {waiting ? <span className="absolute top-1 right-1 h-2 w-2 rounded-full bg-accent" aria-hidden="true" /> : null}
          </PopoverTrigger>
          <PopoverContent align="end" className="menu w-56">
            {([['chat', 'mChat'], ['activity', 'mActivity'], ['report', 'mReport'], ['setup', 'mSetup']] as const).map(([v, k]) => (
              <button key={v} type="button" className="menu-row" onClick={() => { setMenu(false); onView(v); }}>
                {t(k)}
                {v === 'activity' && waiting ? <span className="ml-auto text-xs text-muted">{waiting}</span> : null}
              </button>
            ))}
          </PopoverContent>
        </Popover>
      </div>

      <div className="mt-8 text-center">
        <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-accent text-on-accent"><Zap className="h-5 w-5" aria-hidden="true" /></span>
        <h1 className="mt-4 text-[28px] leading-tight font-medium tracking-[-0.02em]">{t('zapAsk')}</h1>
      </div>

      <form onSubmit={submit} className="mt-6 rounded-3xl border border-line bg-card p-3 transition focus-within:border-ink">
        {question ? <p className="mx-2 mt-1 mb-2 flex gap-2 text-sm text-ink"><Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />{question}</p> : null}
        <textarea
          rows={3}
          className="block w-full resize-none bg-transparent px-2 py-1 text-[15px] leading-relaxed text-ink outline-none placeholder:text-faint"
          value={text}
          maxLength={1000}
          disabled={busy}
          aria-label={t('zapAsk')}
          placeholder={question ? '' : t('zapPh')}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
        />
        <div className="flex items-center gap-3">
          <span role="status" className="pl-2 text-[13px] text-muted">{busy ? `${t('building')}…` : ''}</span>
          <button type="submit" className="btn btn-bolt btn-sm ml-auto" disabled={busy || !text.trim()}>
            {busy ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : <ArrowUp className="h-4 w-4" aria-hidden="true" />}
            {t('build')}
          </button>
        </div>
      </form>
      {problem ? (
        <p role="alert" className="mt-3 flex items-center gap-3 rounded-2xl bg-surface px-4 py-2.5 text-[13px] text-soft">
          <span className="flex-1">{problem}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen({ id: null, rule: { ...DEFAULT_RULE, dry_run: false } })}>{t('new')}</button>
        </p>
      ) : null}
      {!question && !busy ? (
        <div className="mt-3 grid grid-cols-2 gap-2">
          {['ex1', 'ex2', 'ex3', 'ex4'].map((k) => (
            <button key={k} type="button" className="rounded-2xl border border-line px-4 py-3 text-left text-[13px] leading-snug text-soft transition hover:border-ink hover:text-ink" onClick={() => setText(t(k))}>
              {t(k)}
            </button>
          ))}
        </div>
      ) : null}

      {flows.rules.length ? (
        <section className="mt-12">
          <h2 className="mb-3 text-[15px] font-semibold">{t('yours')}</h2>
          <FlowNotes flows={flows} canEdit />
          <FlowList flows={flows} channels={channels} canEdit onOpen={(r) => setOpen({ id: r.id, rule: r })} />
        </section>
      ) : null}
      <FlowToast text={toast} />
    </div>
  );
}

function ChangeBox({ busy, note, onAsk }: { busy: boolean; note: string | null; onAsk: (say: string) => Promise<unknown> }) {
  const t = useT(flowMessages);
  const [say, setSay] = useState('');
  return (
    <form
      className="mt-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (say.trim() && !busy) void onAsk(say.trim());
      }}
    >
      {note ? <p role="status" className="mb-2 flex gap-2 text-[13px] text-soft"><Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />{note}</p> : null}
      <div className="flex items-center gap-2 rounded-full border border-line bg-card py-1.5 pr-1.5 pl-4 focus-within:border-ink">
        <Zap className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
        <input className="min-w-0 flex-1 bg-transparent py-1 text-sm text-ink outline-none placeholder:text-faint" value={say} maxLength={250} disabled={busy} aria-label={t('change')} placeholder={`${t('change')}: ${t('changePh')}`} onChange={(e) => setSay(e.target.value)} />
        <button type="submit" className="btn btn-ghost btn-sm" disabled={busy || !say.trim()}>
          {busy ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
          {t('apply')}
        </button>
      </div>
    </form>
  );
}

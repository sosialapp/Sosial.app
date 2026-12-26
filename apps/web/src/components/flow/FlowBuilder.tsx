'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Check, ChevronRight, LoaderCircle, Plus, Send, Trash2, X } from 'lucide-react';
import ChannelAvatar from '@/components/ChannelAvatar';
import SegmentedPills from '@/components/ui/segmented-pills';
import FlowCanvas, { postsLabel, type FlowRun } from '@/components/flow/FlowCanvas';
import PostPicker from '@/components/flow/PostPicker';
import { channelAvatar } from '@/lib/channelAvatar';
import { MATCH_MODES, MAX_EXTRA_RESPONSES, channelLabel, replyLimit, type AutoReplyChannel, type RuleValues } from '@/lib/autoReply';
import { autoName, canPickPosts, flowGaps, setChannel, setThen, setTrigger, stepText, thenSteps, triggersFor, tryFlow, withStepText, type FlowStep, type TryResult } from '@/lib/flow/model';
import { automationMessages } from '@/lib/i18n/automations';
import { flowMessages } from '@/lib/i18n/flow';
import { useT } from '@/lib/i18n/client';
import { fill } from '@/lib/i18n/locales';

const MATCH_KEY = { word: 'matchWord', contains: 'matchContains', exact: 'matchExact' } as const;
const CUSTOMER = 'Ana Reyes';

/**
 * One flow, start to finish: look at the picture, change a step in the side
 * panel, try it, turn it on. Auto-replies and Zap both use it.
 */
export default function FlowBuilder({
  initial,
  saved,
  channels,
  minDelay,
  canEdit,
  choosePosts = false,
  firstStep = null,
  onBack,
  onSave,
  onDelete,
  under,
}: {
  initial: RuleValues;
  /** Already an auto-reply (false: a draft that was never on). */
  saved: boolean;
  channels: AutoReplyChannel[];
  minDelay: number;
  canEdit: boolean;
  /** Open with "choose posts" on, and none ticked. */
  choosePosts?: boolean;
  firstStep?: FlowStep | null;
  onBack: () => void;
  /** live: switch it on now. Returns what went wrong, or null. */
  onSave: (rule: RuleValues, live: boolean) => Promise<string | null>;
  onDelete?: () => Promise<void>;
  /** Below the picture (Zap's "change something" box). */
  under?: (rule: RuleValues) => ReactNode;
}) {
  const t = useT(flowMessages);
  const [rule, setRule] = useState(initial);
  const [dirty, setDirty] = useState(false);
  const [picking, setPicking] = useState(choosePosts || !!initial.only_posts?.length);
  const [step, setStep] = useState<FlowStep | null>(firstStep ?? (choosePosts ? 'when' : null));
  const [run, setRun] = useState<FlowRun | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const channel = channels.find((c) => c.id === rule.channel_id) ?? null;
  const gaps = flowGaps(rule, picking).filter((g) => !(saved && g.key === 'needChannel' && !initial.channel_id));
  const steps: FlowStep[] = ['when', 'if', ...thenSteps(rule)];
  const live = saved && rule.enabled && !rule.dry_run;

  const patch = useCallback((next: RuleValues | ((r: RuleValues) => RuleValues)) => {
    setRule(next);
    setDirty(true);
    setRun(null);
    setErr(null);
  }, []);

  const save = async (on: boolean) => {
    // Something is missing: open the step that needs it instead.
    if (gaps.length) return setStep(gaps[0].step);
    setBusy(true);
    setErr(null);
    const out: RuleValues = {
      ...rule,
      name: rule.name.trim() || autoName(rule),
      delay_seconds: Math.max(rule.delay_seconds, minDelay),
      only_posts: picking && rule.scope !== 'messages' ? rule.only_posts ?? [] : [],
      ...(on ? { enabled: true, dry_run: false } : {}),
    };
    const problem = await onSave(out, on);
    setBusy(false);
    if (problem) setErr(problem);
    else setDirty(false);
  };

  const back = () => {
    if (dirty && !window.confirm(t('leaveAsk'))) return;
    onBack();
  };

  const nextStep = () => {
    const i = step ? steps.indexOf(step) : -1;
    setStep(steps[i + 1] ?? null);
  };

  const status = !saved ? 'draft' : !rule.enabled ? 'off' : rule.dry_run ? 'test' : 'on';

  return (
    <section>
      <header className="flex items-center gap-2">
        <button type="button" className="icon-btn" aria-label={t('back')} title={t('back')} onClick={back}>
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        </button>
        <input
          className="min-w-0 flex-1 rounded-lg bg-transparent px-1.5 py-1 text-lg font-semibold tracking-tight outline-none placeholder:text-faint focus-visible:bg-surface"
          value={rule.name}
          maxLength={80}
          disabled={!canEdit}
          placeholder={autoName(rule) || t('namePh')}
          aria-label={t('name')}
          onChange={(e) => patch((r) => ({ ...r, name: e.target.value }))}
        />
        <span className={`inline-flex shrink-0 items-center gap-1.5 text-[13px] ${status === 'on' ? 'text-[#2E7D4F] dark:text-[#8fd0a0]' : 'text-muted'}`}>
          <span className={`h-2 w-2 rounded-full ${status === 'on' ? 'bg-[#2E9E5B]' : status === 'test' ? 'bg-accent' : 'bg-line'}`} aria-hidden="true" />
          {t(status)}
        </span>
        {canEdit ? (
          <div className="ml-2 flex shrink-0 items-center gap-2">
            {onDelete ? (
              <button
                type="button"
                className="icon-btn"
                aria-label={t('delete')}
                title={t('delete')}
                disabled={busy}
                onClick={() => {
                  if (window.confirm(fill(t('deleteAsk'), { name: rule.name || autoName(rule) }))) void onDelete();
                }}
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              </button>
            ) : null}
            {saved ? (
              <button type="button" className={`btn btn-sm ${live ? 'btn-bolt' : 'btn-ghost'}`} disabled={busy || !dirty} onClick={() => void save(false)}>
                {t('save')}
              </button>
            ) : null}
            {!live ? (
              <button type="button" className="btn btn-bolt btn-sm" disabled={busy} onClick={() => void save(true)}>
                {busy ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
                {t('turnOn')}
              </button>
            ) : null}
          </div>
        ) : null}
      </header>
      {err ? (
        <p role="alert" className="mt-3 rounded-2xl bg-[#FDEBEC] px-4 py-3 text-sm font-semibold text-[#9F2F2D] dark:bg-[#2c1b1b] dark:text-[#f2a8a8]">
          {err}
        </p>
      ) : null}

      <div className="mt-4 grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0">
          <FlowCanvas
            rule={rule}
            channel={channel}
            posts={postsLabel(t, rule, picking)}
            gaps={gaps}
            selected={step}
            run={run}
            disabled={!canEdit}
            onSelect={(s) => setStep((cur) => (cur === s ? null : s))}
            onAdd={(s) => {
              patch((r) => setThen(r, { reply: true, dm: true }));
              setStep(s);
            }}
          />
          {under?.(rule)}
        </div>

        <aside className="rounded-2xl border border-line bg-card p-4 lg:sticky lg:top-6">
          {step ? (
            <>
              <div className="mb-4 flex items-center gap-2">
                <h2 className="flex-1 text-[15px] font-semibold">{t(step === 'when' ? 'when' : step === 'if' ? 'if' : step === 'dm' ? 'dm' : rule.scope === 'messages' ? 'replyMsg' : rule.scope === 'both' ? 'replyBoth' : 'reply')}</h2>
                <button type="button" className="icon-btn" aria-label={t('done')} onClick={() => setStep(null)}>
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
              <fieldset disabled={!canEdit} className="min-w-0">
                {step === 'when' ? (
                  <WhenPanel rule={rule} channels={channels} picking={picking} onPicking={setPicking} onChange={patch} />
                ) : step === 'if' ? (
                  <IfPanel rule={rule} onChange={patch} />
                ) : (
                  <ThenPanel key={step} step={step} rule={rule} provider={channel?.provider ?? null} minDelay={minDelay} onChange={patch} onRemove={thenSteps(rule).length > 1 ? () => { patch((r) => setThen(r, { reply: step === 'dm', dm: step === 'reply' })); setStep(null); } : undefined} />
                )}
              </fieldset>
              <button type="button" className="btn btn-ghost btn-sm mt-5 w-full" onClick={nextStep}>
                {steps.indexOf(step) === steps.length - 1 ? t('try') : t('next')}
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </>
          ) : (
            <TryPanel rule={rule} provider={channel?.provider ?? 'instagram'} ready={!gaps.some((g) => g.step !== 'when')} onRun={setRun} />
          )}
        </aside>
      </div>
    </section>
  );
}

type Change = (next: (r: RuleValues) => RuleValues) => void;

function Label({ children }: { children: ReactNode }) {
  return <span className="mb-1.5 block text-[13px] font-semibold text-ink">{children}</span>;
}

/* ------------------------------------------------------------------- when --- */

function WhenPanel({ rule, channels, picking, onPicking, onChange }: { rule: RuleValues; channels: AutoReplyChannel[]; picking: boolean; onPicking: (v: boolean) => void; onChange: Change }) {
  const t = useT(flowMessages);
  const usable = channels.filter((c) => c.status === 'connected' && triggersFor(c.provider).length);
  const channel = usable.find((c) => c.id === rule.channel_id) ?? null;
  const kinds = channel ? triggersFor(channel.provider) : [];
  if (!usable.length) {
    return (
      <p className="text-sm text-muted">
        {t('noChannel')}{' '}
        <Link href="/channels" className="font-semibold text-ink underline">{t('connect')}</Link>
      </p>
    );
  }
  return (
    <div className="space-y-5">
      <div role="radiogroup" aria-label={t('channel')}>
        <Label>{t('channel')}</Label>
        <div className="-mx-1 max-h-56 space-y-0.5 overflow-y-auto overscroll-contain">
          {usable.map((c) => {
            const on = c.id === rule.channel_id;
            return (
              <button
                key={c.id}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => {
                  if (on) return;
                  onPicking(false);
                  onChange((r) => setChannel(r, c));
                }}
                className={`flex w-full items-center gap-2.5 rounded-xl p-1.5 text-left transition ${on ? 'bg-surface' : 'hover:bg-surface/60'}`}
              >
                <ChannelAvatar provider={c.provider} avatar={channelAvatar(c.metadata)} size={30} />
                <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{channelLabel(c)}</span>
                {on ? <Check className="mr-1 h-4 w-4 shrink-0 text-ink" aria-hidden="true" /> : null}
              </button>
            );
          })}
        </div>
      </div>
      {kinds.length > 1 ? (
        <div>
          <Label>{t('starts')}</Label>
          <SegmentedPills ariaLabel={t('starts')} className="w-fit" value={rule.scope} onChange={(v) => onChange((r) => setTrigger(r, v))} options={kinds.map((k) => ({ value: k, label: t(k) }))} />
        </div>
      ) : null}
      {channel && rule.scope !== 'messages' ? (
        canPickPosts(channel.provider) ? (
          <div>
            <Label>{t('which')}</Label>
            <SegmentedPills
              ariaLabel={t('which')}
              className="w-fit"
              value={picking ? 'pick' : 'all'}
              onChange={(v) => {
                onPicking(v === 'pick');
                if (v === 'all') onChange((r) => ({ ...r, only_posts: [] }));
              }}
              options={[{ value: 'all', label: t('allPosts') }, { value: 'pick', label: t('pick') }]}
            />
            {picking ? (
              <div className="mt-3">
                <PostPicker key={channel.id} channelId={channel.id} value={rule.only_posts ?? []} onChange={(ids) => onChange((r) => ({ ...r, only_posts: ids }))} />
              </div>
            ) : null}
          </div>
        ) : (
          <p className="text-[13px] text-muted">{t('cantPick')}</p>
        )
      ) : null}
    </div>
  );
}

/* --------------------------------------------------------------------- if --- */

function IfPanel({ rule, onChange }: { rule: RuleValues; onChange: Change }) {
  const t = useT(flowMessages);
  const ta = useT(automationMessages);
  return (
    <div className="space-y-4">
      <div>
        <Label>{t('words')}</Label>
        <WordsInput value={rule.keywords} max={50} label={t('words')} placeholder={t('wordsPh')} autoFocus={!rule.keywords.length} onChange={(keywords) => onChange((r) => ({ ...r, keywords }))} />
      </div>
      <More>
        <SegmentedPills ariaLabel={ta('allOrAny')} className="w-fit" value={rule.keyword_mode} onChange={(v) => onChange((r) => ({ ...r, keyword_mode: v }))} options={[{ value: 'any', label: ta('anyWord') }, { value: 'all', label: ta('allWords') }]} />
        <label className="block">
          <Label>{ta('matching')}</Label>
          <select className="field" value={rule.match_mode} onChange={(e) => onChange((r) => ({ ...r, match_mode: e.target.value as RuleValues['match_mode'] }))}>
            {MATCH_MODES.map((m) => (
              <option key={m.value} value={m.value}>{ta(MATCH_KEY[m.value])}</option>
            ))}
          </select>
        </label>
        <div>
          <Label>{ta('escalate')}</Label>
          <WordsInput value={rule.escalate_keywords} max={20} label={ta('escalate')} placeholder={ta('escalatePh')} onChange={(escalate_keywords) => onChange((r) => ({ ...r, escalate_keywords }))} />
        </div>
      </More>
    </div>
  );
}

function WordsInput({ value, max, label, placeholder, autoFocus, onChange }: { value: string[]; max: number; label: string; placeholder: string; autoFocus?: boolean; onChange: (v: string[]) => void }) {
  const t = useT(flowMessages);
  const [text, setText] = useState('');
  const add = (raw: string) => {
    const next = [...value];
    for (const w of raw.split(/[,\n]/).map((x) => x.trim().slice(0, 100)).filter(Boolean)) {
      if (next.length < max && !next.some((x) => x.toLowerCase() === w.toLowerCase())) next.push(w);
    }
    if (next.length !== value.length) onChange(next);
    setText('');
  };
  return (
    <div className="flex flex-wrap gap-1.5 rounded-xl border border-line bg-paper p-2 focus-within:border-ink">
      {value.map((w) => (
        <span key={w} className="inline-flex max-w-full items-center gap-1 rounded-full bg-surface py-1 pr-1 pl-2.5 text-[13px] text-ink">
          <span className="truncate">{w}</span>
          <button type="button" className="grid h-5 w-5 shrink-0 place-items-center rounded-full text-muted hover:text-ink" aria-label={fill(t('remove'), { word: w })} onClick={() => onChange(value.filter((x) => x !== w))}>
            <X className="h-3 w-3" aria-hidden="true" />
          </button>
        </span>
      ))}
      <input
        autoFocus={autoFocus}
        className="min-w-32 flex-1 bg-transparent px-1.5 py-1 text-[13px] text-ink outline-none placeholder:text-faint"
        value={text}
        aria-label={label}
        placeholder={value.length ? '' : placeholder}
        onChange={(e) => (/[,\n]/.test(e.target.value) ? add(e.target.value) : setText(e.target.value))}
        onBlur={() => add(text)}
        onKeyDown={(e) => {
          // Enter also ends an IME word (Japanese, Chinese): not a new chip yet.
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            add(text);
          } else if (e.key === 'Backspace' && !text && value.length) onChange(value.slice(0, -1));
        }}
      />
    </div>
  );
}

/* ------------------------------------------------------------------- then --- */

function ThenPanel({ step, rule, provider, minDelay, onChange, onRemove }: { step: 'reply' | 'dm'; rule: RuleValues; provider: string | null; minDelay: number; onChange: Change; onRemove?: () => void }) {
  const t = useT(flowMessages);
  const { text, variants } = stepText(rule, step);
  const texts = [text, ...variants];
  const limit = replyLimit(step === 'dm' || rule.scope === 'messages' ? 'message' : 'comment', provider ?? '');
  const set = (next: string[]) => onChange((r) => withStepText(r, step, next[0] ?? '', next.slice(1)));
  const num = (k: 'delay_seconds' | 'daily_cap' | 'per_post_cap' | 'cooldown_minutes', label: string, min: number, max: number) => (
    <label className="flex items-center gap-3 text-[13px] text-soft">
      <span className="flex-1">{label}</span>
      <input
        type="number"
        min={min}
        max={max}
        className="field !w-24 !py-1.5 text-center tabular-nums"
        value={rule[k]}
        onChange={(e) => onChange((r) => ({ ...r, [k]: Number(e.target.value) }))}
        onBlur={() => onChange((r) => ({ ...r, [k]: Math.round(Math.min(max, Math.max(min, Number(r[k]) || min))) }))}
      />
    </label>
  );
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        {texts.map((v, i) => (
          <SayBox key={i} value={v} limit={limit} autoFocus={!v && i === texts.length - 1} onChange={(x) => set(texts.map((y, j) => (j === i ? x : y)))} onRemove={i ? () => set(texts.filter((_, j) => j !== i)) : undefined} />
        ))}
        {text.trim() && variants.length < MAX_EXTRA_RESPONSES ? (
          <div>
            <button type="button" className="inline-flex items-center gap-1 text-[13px] font-semibold text-soft hover:text-ink" onClick={() => set([...texts, ''])}>
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              {t('otherWay')}
            </button>
            {variants.length ? <p className="mt-1 text-xs text-muted">{t('otherHint')}</p> : null}
          </div>
        ) : null}
      </div>
      <More>
        {num('delay_seconds', t('waitFor'), minDelay, 3600)}
        {num('daily_cap', t('perDay'), 1, 1000)}
        {rule.scope !== 'messages' ? num('per_post_cap', t('perPost'), 1, 500) : null}
        {num('cooldown_minutes', t('again'), 0, 43200)}
        {rule.scope !== 'comments' ? (
          <label className="flex items-center gap-3 text-[13px] text-soft">
            <span className="flex-1">{t('first')}</span>
            <input type="checkbox" className="h-4 w-4" checked={rule.first_reply_only} onChange={(e) => onChange((r) => ({ ...r, first_reply_only: e.target.checked }))} />
          </label>
        ) : null}
      </More>
      {onRemove ? (
        <button type="button" className="text-[13px] font-semibold text-[#9F2F2D] dark:text-[#f2a8a8]" onClick={onRemove}>
          {t('removeStep')}
        </button>
      ) : null}
    </div>
  );
}

function SayBox({ value, limit, autoFocus, onChange, onRemove }: { value: string; limit: number; autoFocus?: boolean; onChange: (v: string) => void; onRemove?: () => void }) {
  const t = useT(flowMessages);
  const ref = useRef<HTMLTextAreaElement>(null);
  const insertName = () => {
    const el = ref.current;
    const at = el?.selectionStart ?? value.length;
    const token = '{{first_name}}';
    onChange(value.slice(0, at) + token + value.slice(el?.selectionEnd ?? at));
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(at + token.length, at + token.length);
    });
  };
  const over = value.length > limit;
  return (
    <div className="rounded-xl border border-line bg-paper focus-within:border-ink">
      <textarea ref={ref} rows={4} autoFocus={autoFocus} maxLength={5000} className="block w-full resize-y bg-transparent px-3 py-2.5 text-sm text-ink outline-none placeholder:text-faint" value={value} aria-label={t('text')} placeholder={t('textPh')} onChange={(e) => onChange(e.target.value)} />
      <div className="flex items-center gap-3 px-3 pb-2 text-xs">
        <button type="button" className="font-semibold text-muted hover:text-ink" onMouseDown={(e) => e.preventDefault()} onClick={insertName}>{t('firstName')}</button>
        <span className={`ml-auto tabular-nums ${over ? 'font-semibold text-[#9F2F2D] dark:text-[#f2a8a8]' : 'text-faint'}`}>{over || value.length > limit * 0.8 ? `${value.length} / ${limit}` : ''}</span>
        {onRemove ? (
          <button type="button" className="text-muted hover:text-ink" aria-label={t('delete')} onClick={onRemove}>
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        ) : null}
      </div>
    </div>
  );
}

function More({ children }: { children: ReactNode }) {
  const t = useT(flowMessages);
  return (
    <details className="group">
      <summary className="flex cursor-pointer list-none items-center gap-1 text-[13px] font-semibold text-muted hover:text-ink [&::-webkit-details-marker]:hidden">
        <ChevronRight className="h-3.5 w-3.5 transition group-open:rotate-90" aria-hidden="true" />
        {t('more')}
      </summary>
      <div className="mt-3 space-y-3">{children}</div>
    </details>
  );
}

/* -------------------------------------------------------------------- try --- */

function TryPanel({ rule, provider, ready, onRun }: { rule: RuleValues; provider: string; ready: boolean; onRun: (r: FlowRun | null) => void }) {
  const t = useT(flowMessages);
  const [kind, setKind] = useState<'comment' | 'message'>('comment');
  const real = rule.scope === 'both' ? kind : rule.scope === 'messages' ? 'message' : 'comment';
  const [text, setText] = useState('');
  const [said, setSaid] = useState<{ text: string; kind: 'comment' | 'message' } | null>(null);
  const [out, setOut] = useState<TryResult | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const stop = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  };
  useEffect(() => stop, []);

  const go = (body: string) => {
    const msg = body.trim();
    if (!msg || !ready) return;
    stop();
    const res = tryFlow(rule, msg, real, { name: CUSTOMER, platform: provider });
    setSaid({ text: msg, kind: real });
    setText('');
    setOut(null);
    // Walk the picture step by step, then show what comes out.
    const wait = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 420;
    const at = (n: number, fn: () => void) => timers.current.push(setTimeout(fn, n * wait));
    onRun({ passed: ['when'] });
    if (res.state !== 'match') {
      at(1, () => {
        onRun({ passed: ['when'], stopped: { at: 'if', person: res.state === 'person' } });
        setOut(res);
      });
      return;
    }
    at(1, () => onRun({ passed: ['when', 'if'] }));
    at(2, () => {
      const done = thenSteps(rule).filter((s) => real === 'comment' || thenSteps(rule).length === 1 || s === 'dm');
      onRun({ passed: ['when', 'if', ...done] });
      setOut(res);
    });
  };

  const sample = rule.keywords[0];
  return (
    <div>
      <h2 className="text-[15px] font-semibold">{t('try')}</h2>
      <p className="mt-1 text-[13px] text-muted">{t('tryHint')}</p>
      {rule.scope === 'both' ? (
        <SegmentedPills ariaLabel={t('try')} size="sm" className="mt-3 w-fit" value={kind} onChange={setKind} options={[{ value: 'comment', label: t('comments') }, { value: 'message', label: t('messages') }]} />
      ) : null}

      <div className="mt-4 min-h-36 space-y-2.5 rounded-xl bg-paper p-3" aria-live="polite">
        {said ? (
          <>
            <Bubble>{said.text}</Bubble>
            {out === null ? (
              <p className="flow-dots" aria-hidden="true"><i /><i /><i /></p>
            ) : out.state === 'match' ? (
              <>
                {out.reply ? <Bubble mine>{out.reply}</Bubble> : null}
                {out.dm ? <Bubble mine tag={t('privately')}>{out.dm}</Bubble> : null}
                <p className="pt-1 text-center text-xs font-semibold text-[#2E7D4F] dark:text-[#8fd0a0]">{t('works')}</p>
              </>
            ) : (
              <p className="pt-1 text-center text-xs text-muted">{t(out.state === 'person' ? 'person' : 'noMatch')}</p>
            )}
          </>
        ) : ready && sample ? (
          <button type="button" className="rounded-2xl rounded-tl-md bg-surface px-3 py-2 text-left text-[13px] text-soft hover:text-ink" onClick={() => go(sample)}>
            {sample}
          </button>
        ) : (
          <p className="pt-10 text-center text-xs text-muted">{t('tryBlocked')}</p>
        )}
      </div>

      <form
        className="mt-3 flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          go(text);
        }}
      >
        <input className="field !rounded-full" value={text} maxLength={1000} disabled={!ready} aria-label={t(real === 'message' ? 'tryPhMsg' : 'tryPh')} placeholder={t(real === 'message' ? 'tryPhMsg' : 'tryPh')} onChange={(e) => setText(e.target.value)} />
        <button type="submit" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-accent text-on-accent transition disabled:opacity-40" disabled={!ready || !text.trim()} aria-label={t('send')}>
          <Send className="h-4 w-4" aria-hidden="true" />
        </button>
      </form>
    </div>
  );
}

function Bubble({ children, mine, tag }: { children: ReactNode; mine?: boolean; tag?: string }) {
  return (
    <div className={`flow-bubble flex flex-col ${mine ? 'items-end' : 'items-start'}`}>
      {tag ? <span className="mb-0.5 text-[11px] text-muted">{tag}</span> : null}
      <p className={`max-w-[88%] rounded-2xl px-3 py-2 text-[13px] break-words whitespace-pre-wrap ${mine ? 'rounded-tr-md bg-accent text-on-accent' : 'rounded-tl-md bg-surface text-ink'}`}>{children}</p>
    </div>
  );
}

'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowUp, LoaderCircle, MoreHorizontal } from 'lucide-react';
import SosialBolt from '@/components/SosialBolt';
import FlowBuilder from '@/components/flow/FlowBuilder';
import FlowList, { FlowNotes, FlowToast } from '@/components/flow/FlowList';
import ZapTalk, { TalkMenu } from '@/components/flow/ZapTalk';
import { useFlows } from '@/components/flow/useFlows';
import { useZapTalk } from '@/components/flow/useZapTalk';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { AUTO_REPLY_LIMITS, autoReplyTier, type AutoReplyChannel, type AutoReplyRule, type AutoReplySettings, type RuleValues } from '@/lib/autoReply';
import { autoName } from '@/lib/flow/model';
import type { FlowDraft } from '@/lib/zap/talk';
import { flowMessages } from '@/lib/i18n/flow';
import { useT } from '@/lib/i18n/client';
import { fill } from '@/lib/i18n/locales';

export type ZapView = 'activity' | 'report' | 'setup';

/**
 * Zap on computers: say what you want, watch Zap draw the flow, turn it on.
 * It is one chat, so you can answer, ask for a change, or come back to it
 * later under Past chats. Everything else Zap does is behind the small menu.
 */
export default function ZapHome({
  plan,
  channels,
  initialRules,
  initialSettings,
  waiting,
  initialChat,
  onView,
}: {
  plan: string;
  channels: (AutoReplyChannel & { status: string })[];
  initialRules: AutoReplyRule[];
  initialSettings: AutoReplySettings;
  waiting: number;
  /** the chat in the address (/zap?chat=…) */
  initialChat?: string;
  onView: (v: ZapView) => void;
}) {
  const t = useT(flowMessages);
  const flows = useFlows(initialRules, initialSettings);
  const talk = useZapTalk(initialChat);
  const minDelay = AUTO_REPLY_LIMITS[autoReplyTier(plan)].minDelaySeconds;
  const [text, setText] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  /** A flow from the chat, open in the editor. */
  const [draft, setDraft] = useState<FlowDraft | null>(null);
  const [open, setOpen] = useState<AutoReplyRule | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(id);
  }, [toast]);

  const talking = talk.messages.length > 0;
  const busy = talk.step !== null;

  const submit = async () => {
    const say = text.trim();
    if (!say || busy) return;
    setText('');
    // Put back when it went wrong, so it can be sent again.
    if (!(await talk.send(say))) setText((now) => now || say);
  };

  /** Save a flow Zap drew and switch it on. Returns what went wrong, or null. */
  const turnOn = async (d: FlowDraft, values: RuleValues): Promise<string | null> => {
    const rule = { ...values, name: values.name.trim() || autoName(values), delay_seconds: Math.max(values.delay_seconds, minDelay), enabled: true, dry_run: false };
    try {
      const res = await fetch('/api/zap/actions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: d.id, do: 'approve', rule, live: true }),
      });
      const r = (await res.json().catch(() => ({}))) as { rule?: AutoReplyRule; error?: string };
      if (!res.ok || !r.rule) return r.error || t('failed');
      flows.put(r.rule);
      talk.turnedOn({ ...d, rule }, r.rule.id);
      window.dispatchEvent(new Event('sosial:zap-changed'));
      return null;
    } catch {
      return t('failed');
    }
  };

  if (draft) {
    return (
      <div className="pt-8">
        <FlowBuilder
          key={draft.id}
          initial={draft.rule}
          saved={false}
          channels={channels}
          minDelay={minDelay}
          canEdit
          choosePosts={draft.choosePosts}
          onBack={() => setDraft(null)}
          onSave={async (rule) => {
            const wrong = await turnOn(draft, rule);
            if (!wrong) setDraft(null);
            return wrong;
          }}
        />
      </div>
    );
  }

  if (open) {
    return (
      <div className="pt-8">
        <FlowBuilder
          initial={open}
          saved
          channels={channels}
          minDelay={minDelay}
          canEdit
          onBack={() => setOpen(null)}
          onSave={async (rule, live) => {
            const wrong = await flows.save(open.id, rule);
            if (wrong) return wrong;
            setOpen(null);
            setToast(live ? fill(t('isOn'), { name: rule.name || autoName(rule) }) : t('saved'));
            return null;
          }}
          onDelete={async () => { if (await flows.remove(open.id)) setOpen(null); }}
        />
      </div>
    );
  }

  const prompt = (
    <form
      data-tour="zap-ask"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      className={`flex items-end gap-2 rounded-[26px] border border-line bg-card p-2 pl-4 transition focus-within:border-ink ${talking ? 'shadow-[0_8px_30px_rgba(28,26,20,0.12)]' : ''}`}
    >
      <textarea
        ref={box}
        rows={talking ? 1 : 3}
        autoFocus
        className={`field-sizing-content block max-h-48 ${talking ? '' : 'min-h-20'} min-w-0 flex-1 resize-none bg-transparent py-2 text-[15px] leading-relaxed text-ink outline-none placeholder:text-faint`}
        value={text}
        maxLength={4000}
        aria-label={t('zapAsk')}
        placeholder={t(talking ? 'talkPh' : 'zapPh')}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void submit();
          }
        }}
      />
      <button type="submit" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-accent text-on-accent transition disabled:opacity-40" disabled={busy || !text.trim()} aria-label={t('send')}>
        {busy ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : <ArrowUp className="h-4 w-4" aria-hidden="true" />}
      </button>
    </form>
  );
  const problem = talk.error ? (
    <p role="alert" className="mb-2 rounded-2xl bg-[#FDEBEC] px-4 py-2.5 text-[13px] font-semibold text-[#9F2F2D] dark:bg-[#2c1b1b] dark:text-[#f2a8a8]">{talk.error}</p>
  ) : null;

  return (
    <div className={`mx-auto flex max-w-3xl flex-col pt-6 ${talking ? 'min-h-[calc(100dvh-4rem)]' : ''}`}>
      <div className="flex items-center justify-end gap-2">
        <TalkMenu talk={talk} onOpen={(id) => void talk.open(id)} onNew={talk.leave} />
        <Popover open={menu} onOpenChange={setMenu}>
          <PopoverTrigger className="icon-btn relative" aria-label={t('menu')} title={t('menu')} data-tour="zap-more">
            <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
            {waiting ? <span className="absolute top-1 right-1 h-2 w-2 rounded-full bg-accent" aria-hidden="true" /> : null}
          </PopoverTrigger>
          <PopoverContent align="end" className="menu w-56">
            {([['activity', 'mActivity'], ['report', 'mReport'], ['setup', 'mSetup']] as const).map(([v, k]) => (
              <button key={v} type="button" className="menu-row w-full" onClick={() => { setMenu(false); onView(v); }}>
                {t(k)}
                {v === 'activity' && waiting ? <span className="ml-auto text-xs text-muted">{waiting}</span> : null}
              </button>
            ))}
          </PopoverContent>
        </Popover>
      </div>

      {talking ? (
        <>
          <ZapTalk
            talk={talk}
            channels={channels}
            onEdit={setDraft}
            onTurnOn={async (d) => talk.setError(await turnOn(d, d.rule))}
            onFlows={talk.leave}
          />
          <div className="sticky bottom-0 z-10 bg-gradient-to-t from-bone from-70% to-transparent pt-6 pb-5">
            {problem}
            {prompt}
          </div>
        </>
      ) : (
        <>
          <div className="mt-8 mb-6 text-center">
            <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-accent-soft"><SosialBolt className="h-7 w-auto" /></span>
            <h1 className="mt-4 text-[28px] leading-tight font-medium tracking-[-0.02em]">{t('zapAsk')}</h1>
          </div>
          {problem}
          {prompt}
          <div className="mt-3 grid grid-cols-2 gap-2" data-tour="zap-examples">
            {['ex1', 'ex2', 'ex3', 'ex4'].map((k) => (
              <button
                key={k}
                type="button"
                className="rounded-2xl border border-line px-4 py-3 text-left text-[13px] leading-snug text-soft transition hover:border-ink hover:text-ink"
                onClick={() => {
                  setText(t(k));
                  box.current?.focus();
                }}
              >
                {t(k)}
              </button>
            ))}
          </div>
          {flows.rules.length ? (
            <section className="mt-12">
              <h2 className="mb-3 text-[15px] font-semibold">{t('yours')}</h2>
              <FlowNotes flows={flows} canEdit />
              <FlowList flows={flows} channels={channels} canEdit onOpen={setOpen} />
            </section>
          ) : null}
        </>
      )}
      <FlowToast text={toast} />
    </div>
  );
}

'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, History, LoaderCircle, Pencil, SquarePen, Trash2 } from 'lucide-react';
import SosialBolt from '@/components/SosialBolt';
import FlowCanvas, { postsLabel } from '@/components/flow/FlowCanvas';
import type { TalkStep, ZapTalkState } from '@/components/flow/useZapTalk';
import { ActionCard } from '@/components/zap/ZapPage';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import type { AutoReplyChannel } from '@/lib/autoReply';
import { autoName, flowGaps } from '@/lib/flow/model';
import type { ChatCard, ChatMessageRow } from '@/lib/zap/chat';
import { chatsByDay, flowDraft, postsFor, stillDrafting, type FlowDraft } from '@/lib/zap/talk';
import { flowMessages } from '@/lib/i18n/flow';
import { useT } from '@/lib/i18n/client';

type Channel = AutoReplyChannel & { status: string };

const STEP_TEXT: Record<TalkStep, string> = {
  think: 'stThink', week_stats: 'stNumbers', waiting: 'stSetup', schedule: 'stCalendar', rules: 'stSetup', settings: 'stSetup',
  draft_rule: 'building', draft_posts: 'stPosts', set_autonomy: 'stSetup', pause: 'stSetup', show_flows: 'stSetup',
};

/** The conversation. A flow Zap built is drawn right under its words, ready to turn on. */
export default function ZapTalk({ talk, channels, onEdit, onTurnOn, onFlows }: {
  talk: ZapTalkState;
  channels: Channel[];
  onEdit: (d: FlowDraft) => void;
  onTurnOn: (d: FlowDraft) => Promise<void>;
  onFlows: () => void;
}) {
  const t = useT(flowMessages);
  const end = useRef<HTMLDivElement>(null);
  const { messages, step, fresh } = talk;
  useEffect(() => {
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const down = () => end.current?.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'end' });
    down();
    // Again once the picture of a flow has its full height.
    const id = setTimeout(down, 320);
    return () => clearTimeout(id);
  }, [messages.length, step]);

  return (
    <div className="flex-1 space-y-7 pt-4 pb-8" aria-live="polite">
      {messages.map((m) =>
        m.role === 'user' ? (
          <div key={m.id} className="flex justify-end">
            <p className="max-w-[80%] rounded-3xl rounded-tr-lg bg-surface px-4 py-2.5 text-[15px] leading-relaxed break-words whitespace-pre-wrap text-ink">{m.text}</p>
          </div>
        ) : (
          <div key={m.id} className="flex gap-3">
            <Bolt />
            <div className="min-w-0 flex-1 space-y-3">
              <Words text={m.text} fresh={m.id === fresh} />
              {(m.cards ?? []).map((c, i) => (
                <Card key={i} card={c} m={m} index={i} talk={talk} channels={channels} onEdit={onEdit} onTurnOn={onTurnOn} onFlows={onFlows} />
              ))}
            </div>
          </div>
        ),
      )}
      {step ? (
        <div className="flex gap-3">
          <Bolt busy />
          <div className="min-w-0 flex-1 space-y-3">
            <p key={STEP_TEXT[step]} role="status" className="zap-step pt-1 text-[15px]"><span className="zap-shine text-muted">{t(STEP_TEXT[step])}…</span></p>
            {step === 'draft_rule' ? <FlowPlan /> : null}
          </div>
        </div>
      ) : null}
      {/* The margin is the prompt box that floats over the end of the page. */}
      <div ref={end} className="scroll-mb-40" />
    </div>
  );
}

function Bolt({ busy }: { busy?: boolean }) {
  return (
    <span className={`relative grid h-8 w-8 shrink-0 place-items-center rounded-full bg-accent-soft ${busy ? 'zap-busy' : ''}`} aria-hidden="true">
      <SosialBolt className="h-[19px] w-auto" />
    </span>
  );
}

/** Zap's words. A new answer comes in word by word, all of it within a second. */
function Words({ text, fresh }: { text: string; fresh: boolean }) {
  const parts = fresh ? text.split(/(\s+)/) : [];
  const gap = Math.min(24, 700 / Math.max(1, parts.length / 2));
  return (
    <p className="pt-1 text-[15px] leading-relaxed break-words whitespace-pre-wrap text-ink">
      {fresh ? parts.map((w, i) => (i % 2 ? w : <span key={i} className="zap-word" style={{ animationDelay: `${Math.round((i / 2) * gap)}ms` }}>{w}</span>)) : text}
    </p>
  );
}

/** Where the flow will be, while Zap builds it. */
function FlowPlan() {
  const line = <svg aria-hidden="true" viewBox="0 0 44 4"><path d="M 0 2 L 44 2" className="flow-line is-hot" /></svg>;
  return (
    <div className="flow-canvas zap-plan" aria-hidden="true">
      <i />{line}<i />{line}<i />
    </div>
  );
}

function Card({ card, m, index, talk, channels, onEdit, onTurnOn, onFlows }: {
  card: ChatCard;
  m: ChatMessageRow;
  index: number;
  talk: ZapTalkState;
  channels: Channel[];
  onEdit: (d: FlowDraft) => void;
  onTurnOn: (d: FlowDraft) => Promise<void>;
  onFlows: () => void;
}) {
  const t = useT(flowMessages);
  // A sent reply can be undone for some seconds: count them down.
  const [now, setNow] = useState(() => Date.now());
  const counting = card.type === 'actions' && card.ids.some((id) => talk.actions[id]?.status === 'approved');
  useEffect(() => {
    if (!counting) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [counting]);

  if (card.type === 'actions' || card.type === 'posts') {
    const rows = card.type === 'actions' ? card.ids.flatMap((id) => talk.actions[id] ?? []) : postsFor(m.id, talk.actions).filter((a) => a.status !== 'thinking');
    return (
      <div className="space-y-3">
        {rows.map((a) => {
          const d = flowDraft(a);
          if (d) return <DraftCard key={a.id} d={d} fresh={m.id === talk.fresh} channels={channels} onEdit={() => onEdit(d)} onTurnOn={() => onTurnOn(d)} />;
          return <ActionCard key={a.id} a={a} channel={channels.find((c) => c.id === a.channel_id)} canManage now={now} onDecide={talk.decide} />;
        })}
        {card.type === 'posts' && stillDrafting(m, talk.actions, Date.now()) ? (
          <p role="status" className="text-[13px]"><span className="zap-shine text-muted">{t('postsSoon')}</span></p>
        ) : null}
      </div>
    );
  }
  if (card.type === 'flows') {
    return <button type="button" className="btn btn-ghost btn-sm" onClick={onFlows}>{t('yours')}</button>;
  }
  const label = card.type === 'pause'
    ? t(card.paused ? 'pauseZap' : 'resumeZap')
    : `${card.channel === '*' ? t('allChannels') : card.channel_label} · ${t(card.skill === 'posting' ? 'setPosts' : 'setReplies')}: ${t(card.level === 'auto' ? 'autopilot' : card.level === 'off' ? 'off' : 'askMe')}`;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-line bg-card px-4 py-3 text-sm">
      <span className="min-w-0 flex-1 font-semibold">{label}</span>
      {card.applied ? <OnMark text={t('applied')} /> : <button type="button" className="btn btn-bolt btn-sm" onClick={() => void talk.apply(m, index)}>{t('doIt')}</button>}
    </div>
  );
}

function OnMark({ text }: { text: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[#2E7D4F] dark:text-[#8fd0a0]">
      <Check className="h-4 w-4" aria-hidden="true" />
      {text}
    </span>
  );
}

/** One flow, drawn: look at it, change it, turn it on. */
function DraftCard({ d, fresh, channels, onEdit, onTurnOn }: { d: FlowDraft; fresh: boolean; channels: Channel[]; onEdit: () => void; onTurnOn: () => Promise<void> }) {
  const t = useT(flowMessages);
  const [busy, setBusy] = useState(false);
  const { rule } = d;
  const name = rule.name.trim() || autoName(rule);
  if (d.state === 'gone') return <p className="text-[13px] text-muted">{name} · {t('replaced')}</p>;
  const open = d.state === 'open';
  const gaps = open ? flowGaps(rule, d.choosePosts) : [];
  return (
    <div>
      <FlowCanvas
        rule={rule}
        channel={channels.find((c) => c.id === rule.channel_id) ?? null}
        posts={postsLabel(t, rule, d.choosePosts)}
        gaps={gaps}
        selected={null}
        run={null}
        disabled
        minHeight={0}
        drawIn={fresh}
        onSelect={() => { if (open) onEdit(); }}
        onAdd={() => undefined}
      />
      <div className="mt-2.5 flex items-center gap-2 pl-1">
        <p className="min-w-0 flex-1 truncate text-[13px] font-semibold text-soft">{name}</p>
        {open ? (
          <>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={onEdit}>
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
              {t('edit')}
            </button>
            <button
              type="button"
              className="btn btn-bolt btn-sm"
              disabled={busy}
              onClick={async () => {
                // Something is missing: the editor opens on it.
                if (gaps.length) return onEdit();
                setBusy(true);
                await onTurnOn();
                setBusy(false);
              }}
            >
              {busy ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
              {t('turnOn')}
            </button>
          </>
        ) : <OnMark text={t('on')} />}
      </div>
    </div>
  );
}

/** Past chats and a new one: always at the top of Zap. */
export function TalkMenu({ talk, onOpen, onNew }: { talk: ZapTalkState; onOpen: (id: string) => void; onNew: () => void }) {
  const t = useT(flowMessages);
  const [open, setOpen] = useState(false);
  return (
    <>
      {talk.messages.length ? (
        <button type="button" className="btn btn-ghost btn-sm" onClick={onNew}>
          <SquarePen className="h-4 w-4" aria-hidden="true" />
          {t('newChat')}
        </button>
      ) : null}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger className="btn btn-ghost btn-sm" data-tour="zap-chats">
          <History className="h-4 w-4" aria-hidden="true" />
          {t('past')}
        </PopoverTrigger>
        <PopoverContent align="end" className="menu max-h-96 w-80 overflow-y-auto overscroll-contain">
          {talk.chats.length ? (
            chatsByDay(talk.chats).map((g) => (
              <section key={g.day}>
                <h3 className="px-3 pt-2 pb-1 text-xs text-muted">{t(g.day)}</h3>
                {g.chats.map((c) => (
                  <div key={c.id} className={`group flex items-center rounded-[9px] ${c.id === talk.chatId ? 'bg-surface' : ''}`}>
                    <button type="button" className="menu-row min-w-0 flex-1 text-left" onClick={() => { setOpen(false); onOpen(c.id); }}>
                      <span className="truncate">{c.title}</span>
                    </button>
                    <button
                      type="button"
                      className="icon-btn opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                      aria-label={`${t('delete')}: ${c.title}`}
                      onClick={() => { if (window.confirm(t('delChat'))) void talk.remove(c.id); }}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </section>
            ))
          ) : (
            <p className="px-3 py-3 text-[13px] text-muted">{t('noChats')}</p>
          )}
        </PopoverContent>
      </Popover>
    </>
  );
}

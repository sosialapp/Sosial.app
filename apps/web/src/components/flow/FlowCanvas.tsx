'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Filter, Hand, Mail, MessageCircle, Plus, Zap } from 'lucide-react';
import ChannelAvatar from '@/components/ChannelAvatar';
import { channelAvatar } from '@/lib/channelAvatar';
import type { AutoReplyChannel, RuleValues } from '@/lib/autoReply';
import { canDmCommenter, stepText, thenSteps, type FlowGap, type FlowStep } from '@/lib/flow/model';
import { flowMessages } from '@/lib/i18n/flow';
import { useT } from '@/lib/i18n/client';
import { fill } from '@/lib/i18n/locales';

/** How far a try has got: steps passed, where it stopped, and why. */
export interface FlowRun {
  passed: FlowStep[];
  stopped?: { at: FlowStep; person: boolean };
}

const MAX_W = 230;
const MIN_W = 172;
const H = 126;
const GAP = 44;
const PAD = 24;
/** Below this the steps go one under another. */
const WIDE = MIN_W * 3 + GAP * 2 + PAD * 2;

type Box = { x: number; y: number };

/** The flow as a picture: when → if → then. Click a step to change it. */
export default function FlowCanvas({
  rule,
  channel,
  posts,
  gaps,
  selected,
  run,
  disabled,
  minHeight = 380,
  drawIn,
  onSelect,
  onAdd,
}: {
  rule: RuleValues;
  channel: AutoReplyChannel | null;
  /** "All posts", "2 posts"… (null: the flow only answers messages) */
  posts: string | null;
  gaps: FlowGap[];
  selected: FlowStep | null;
  run: FlowRun | null;
  disabled?: boolean;
  /** Room for one row of steps, so it still reads as a canvas. */
  minHeight?: number;
  /** Draw it step by step when it first shows (a flow Zap just made). */
  drawIn?: boolean;
  onSelect: (s: FlowStep) => void;
  onAdd: (s: 'reply' | 'dm') => void;
}) {
  const t = useT(flowMessages);
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const steps = thenSteps(rule);
  const missing = (s: FlowStep) => gaps.find((g) => g.step === s);
  const addable: 'reply' | 'dm' | null =
    disabled || rule.scope === 'messages' || !channel || steps.length === 2 ? null : steps[0] === 'dm' ? 'reply' : canDmCommenter(channel.provider) ? 'dm' : null;
  const thens: { step: 'reply' | 'dm'; ghost: boolean }[] = [
    ...steps.map((step) => ({ step, ghost: false })),
    ...(addable ? [{ step: addable, ghost: true }] : []),
  ].sort((a, b) => (a.step === b.step ? 0 : a.step === 'reply' ? -1 : 1));

  // Where each box sits. Sizes are fixed, so the lines never need measuring.
  const wide = width >= WIDE;
  const w = wide ? Math.min(MAX_W, (width - PAD * 2 - GAP * 2) / 3) : Math.min(300, Math.max(0, width - PAD * 2));
  const colH = thens.length * H + (thens.length - 1) * 26;
  const left = wide ? Math.max(PAD, (width - (w * 3 + GAP * 2)) / 2) : Math.max(PAD, (width - w) / 2);
  const top = wide ? Math.max(PAD, (minHeight - colH) / 2) : PAD;
  const midY = top + (colH - H) / 2;
  const at: { when: Box; if: Box; then: Box[] } = wide
    ? {
        when: { x: left, y: midY },
        if: { x: left + w + GAP, y: midY },
        then: thens.map((_, i) => ({ x: left + (w + GAP) * 2, y: top + i * (H + 26) })),
      }
    : {
        when: { x: left, y: PAD },
        if: { x: left, y: PAD + H + GAP },
        then: thens.map((_, i) => ({ x: left, y: PAD + (H + GAP) * (2 + i) })),
      };
  const height = wide ? colH + top * 2 : (H + GAP) * (2 + thens.length) - GAP + PAD * 2;

  const line = (a: Box, b: Box) => {
    if (!wide) return `M ${a.x + w / 2} ${a.y + H} L ${b.x + w / 2} ${b.y}`;
    const x1 = a.x + w;
    const y1 = a.y + H / 2;
    const y2 = b.y + H / 2;
    const mid = (x1 + b.x) / 2;
    return `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${b.x} ${y2}`;
  };
  const passed = (s: FlowStep) => run?.passed.includes(s) ?? false;
  // Under each other, the second "then" follows the first.
  const lines = [
    { key: 'a', d: line(at.when, at.if), hot: passed('if') || run?.stopped?.at === 'if', ghost: false },
    ...thens.map((n, i) => ({
      key: n.step,
      d: wide || i === 0 ? line(at.if, at.then[i]) : line(at.then[i - 1], at.then[i]),
      hot: passed(n.step),
      ghost: n.ghost,
    })),
  ];

  const words = rule.keywords;
  const node = (s: FlowStep, pos: Box, kicker: string, icon: ReactNode, title: string, body: ReactNode) => {
    const gap = missing(s);
    const stop = run?.stopped?.at === s ? run.stopped : null;
    const ok = passed(s);
    return (
      <button
        key={s}
        type="button"
        aria-pressed={selected === s}
        onClick={() => onSelect(s)}
        style={{ left: pos.x, top: pos.y, width: w, height: H, animationDelay: drawIn ? `${s === 'when' ? 0 : s === 'if' ? 260 : 520}ms` : undefined }}
        className={`flow-node ${drawIn ? 'is-in' : ''} ${selected === s ? 'is-on' : ''} ${gap ? 'is-gap' : ''} ${ok ? 'is-ok' : ''} ${stop ? 'is-stop' : ''}`}
      >
        <span className="flex items-center gap-2">
          <span className="flow-icon">{icon}</span>
          <span className="text-xs font-semibold text-muted">{kicker}</span>
          {ok || stop ? (
            <span className={`ml-auto grid h-5 w-5 place-items-center rounded-full ${ok ? 'bg-[#2E9E5B] text-white' : 'bg-surface text-soft'}`}>
              {ok ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Hand className="h-3 w-3" aria-hidden="true" />}
            </span>
          ) : null}
        </span>
        <span className="mt-2 block truncate text-[13.5px] font-semibold text-ink">{title}</span>
        <span className={`mt-0.5 line-clamp-2 text-[12.5px] leading-snug break-words ${gap ? 'font-semibold text-[#8a6100] dark:text-[#e6a417]' : 'text-soft'}`}>
          {gap ? t(gap.key) : body}
        </span>
      </button>
    );
  };

  return (
    <div ref={box} className="flow-canvas" style={{ height: width ? height : minHeight }}>
      {width ? (
        <>
          <svg aria-hidden="true" className="absolute inset-0 h-full w-full">
            {lines.map((l, i) => (
              <path
                key={l.key}
                d={l.d}
                pathLength={drawIn ? 1 : undefined}
                style={drawIn ? { animationDelay: `${i ? 400 : 140}ms` } : undefined}
                className={`flow-line ${drawIn ? 'is-draw' : ''} ${l.hot ? 'is-hot' : ''} ${l.ghost ? 'is-ghost' : ''}`}
              />
            ))}
          </svg>
          {node(
            'when',
            at.when,
            t('when'),
            channel ? <ChannelAvatar provider={channel.provider} avatar={channelAvatar(channel.metadata)} size={26} /> : <Zap className="h-3.5 w-3.5" aria-hidden="true" />,
            t(rule.scope === 'messages' ? 'onMessage' : rule.scope === 'both' ? 'onBoth' : 'onComment'),
            [channel ? channel.display_name || channel.handle || '' : t('allChannels'), posts].filter(Boolean).join(' · '),
          )}
          {node(
            'if',
            at.if,
            t('if'),
            <Filter className="h-3.5 w-3.5" aria-hidden="true" />,
            t(rule.keyword_mode === 'all' && words.length > 1 ? 'saysAll' : 'saysAny'),
            words.join(', '),
          )}
          {thens.map((n, i) =>
            n.ghost ? (
              <button
                key={`add-${n.step}`}
                type="button"
                onClick={() => onAdd(n.step)}
                style={{ left: at.then[i].x, top: at.then[i].y, width: w, height: H }}
                className="flow-add"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                {t(n.step === 'dm' ? 'alsoDm' : 'alsoReply')}
              </button>
            ) : (
              node(
                n.step,
                at.then[i],
                t('then'),
                n.step === 'dm' ? <Mail className="h-3.5 w-3.5" aria-hidden="true" /> : <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />,
                t(n.step === 'dm' ? 'dm' : rule.scope === 'messages' ? 'replyMsg' : rule.scope === 'both' ? 'replyBoth' : 'reply'),
                stepText(rule, n.step).text,
              )
            ),
          )}
        </>
      ) : null}
    </div>
  );
}

export function postsLabel(t: (k: string) => string, rule: Pick<RuleValues, 'scope' | 'only_posts'>, picking: boolean): string | null {
  if (rule.scope === 'messages') return null;
  const n = rule.only_posts?.length ?? 0;
  if (!n) return picking ? t('needPosts') : t('allPosts');
  return n === 1 ? t('onePost') : fill(t('nPosts'), { n });
}

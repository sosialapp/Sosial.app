'use client';

/** WhatsApp stats (p373): messages, reply time, whether they arrived, busy hours and Meta's cost. */

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, LoaderCircle } from '@/components/icons';
import { errorBox } from '@/components/community/parts';
import CrmFrame from '@/components/crm/CrmFrame';
import SegmentedPills from '@/components/ui/segmented-pills';
import { createClient } from '@/lib/supabase/client';
import { costText } from '@/lib/whatsapp';
import { STAT_DAYS, barsOf, busiest, changeText, hourText, niceMax, replyChange, share, timeText, type StatDays, type WhatsappStats as Stats } from '@/lib/whatsappStats';

/** Checked for colour blindness on both card colours; the order in the stack is part of that. */
const COLOURS = '[--s-in:#1f9d55] [--s-out:#2a78d6] [--s-auto:#f2a400] dark:[--s-out:#3987e5] dark:[--s-auto:#c98500]';
const SERIES = [
  { key: 'in', label: 'From customers', fill: 'var(--s-in)' },
  { key: 'out', label: 'From your team', fill: 'var(--s-out)' },
  { key: 'auto', label: 'Automatic', fill: 'var(--s-auto)' },
] as const;
const num = (n: number) => n.toLocaleString('en');
const card = 'min-w-0 rounded-3xl bg-card p-4 sm:p-5';

export default function WhatsappStats({ initial, numbers }: { initial: Stats; numbers: { id: string; label: string }[] }) {
  const router = useRouter();
  const [data, setData] = useState(initial);
  const [days, setDays] = useState<StatDays>(initial.days);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // The last one asked for wins.
  const turn = useRef(0);

  const pick = async (d: StatDays) => {
    const mine = ++turn.current;
    setDays(d);
    setBusy(true);
    setErr(null);
    const { data: got, error } = await createClient().rpc('whatsapp_stats', { p_channel: data.id, p_days: d });
    if (mine !== turn.current) return;
    setBusy(false);
    if (error) {
      setDays(data.days);
      return setErr('Could not load the stats. Try again.');
    }
    setData(got as Stats);
    window.history.replaceState(null, '', `/crm/whatsapp/stats?number=${data.id}&days=${d}`);
  };

  const { now, before } = data;
  const sent = now.out + now.auto;
  const peak = busiest(data.hours);

  return (
    <CrmFrame title="waStats">
      <div className={COLOURS}>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Link href="/crm/whatsapp" className="inline-flex h-9 items-center gap-1.5 rounded-full bg-card px-3.5 text-xs font-bold text-soft transition hover:text-ink"><ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />WhatsApp</Link>
          {numbers.length > 1 ? (
            <select value={data.id} aria-label="Number" onChange={(e) => router.push(`/crm/whatsapp/stats?number=${e.target.value}&days=${days}`)} className="field h-9 !w-auto max-w-full !py-0 text-base lg:text-sm">
              {numbers.map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}
            </select>
          ) : <span className="min-w-0 truncate text-xs text-muted">{numbers[0]?.label}</span>}
          <div className="flex items-center gap-2 sm:ml-auto">
            {busy ? <LoaderCircle className="h-4 w-4 animate-spin text-muted" aria-hidden="true" /> : null}
            <SegmentedPills ariaLabel="Period" value={days} onChange={(d) => void pick(d)} options={STAT_DAYS.map((d) => ({ value: d, label: `${d} days` }))} />
          </div>
        </div>
        {err ? <p className={`${errorBox} mb-3`} role="alert">{err}</p> : null}

        {!data.any ? (
          <section className={`${card} py-10 text-center`}>
            <h2 className="font-display text-xl font-extrabold tracking-tight">No messages yet</h2>
            <p className="mx-auto mt-2 max-w-sm text-sm text-muted">Your stats start with the first message to this number.</p>
          </section>
        ) : (
          <div className={`space-y-4 transition-opacity ${busy ? 'opacity-60' : ''}`} aria-busy={busy}>
            <dl className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
              <Tile label="From customers" value={num(now.in)} note={changeText(data, now.in, before.in) ?? `In ${num(now.chats)} ${now.chats === 1 ? 'chat' : 'chats'}`} />
              <Tile label="New chats" value={num(now.fresh)} note={changeText(data, now.fresh, before.fresh) ?? 'People who wrote for the first time'} />
              <Tile
                label="Usual reply time"
                value={now.reply === null ? 'None yet' : timeText(now.reply)}
                note={replyChange(data) ?? (now.reply === null ? 'Starts with your first reply' : 'Half of your replies were faster')}
              />
              <Tile
                label="Waiting now"
                value={num(data.waiting)}
                note={data.waiting && data.oldest ? <Since at={data.oldest} /> : 'Everyone has an answer'}
                href={data.waiting ? '/crm/chats' : undefined}
              />
            </dl>

            <Messages data={data} />

            <div className="grid items-start gap-4 lg:grid-cols-2">
              <section className={card}>
                <h2 className="text-base font-bold">When customers write</h2>
                <p className="mt-0.5 text-xs text-muted">{peak ? `Busiest from ${peak}` : 'No messages in this period'}</p>
                <Hours hours={data.hours} />
              </section>

              <div className="grid gap-4">
                <section className={card}>
                  <h2 className="text-base font-bold">Did they arrive?</h2>
                  {sent + now.failed === 0 ? <p className="mt-1 text-sm text-muted">Nothing sent in this period.</p> : (
                    <>
                      <ul className="mt-3 space-y-3">
                        <Part label="Delivered" n={now.delivered} of={sent + now.failed} fill="var(--s-out)" />
                        <Part label="Read" n={now.read} of={sent + now.failed} fill="var(--s-out)" />
                        <Part label="Not sent" n={now.failed} of={sent + now.failed} fill="#d9534f" />
                      </ul>
                      <p className="mt-3 text-xs text-muted">Of {num(sent + now.failed)} {sent + now.failed === 1 ? 'message' : 'messages'} to customers. Some people hide when they read a message.</p>
                    </>
                  )}
                </section>
                <section className={card}>
                  <h2 className="text-base font-bold">Automatic replies and cost</h2>
                  <dl className="mt-2 text-sm">
                    <Line label="Automatic replies" value={num(now.auto)} />
                    <Line label="Asked for a person" value={num(now.person)} />
                    <Line label="Free replies from Meta" value={num(now.free)} />
                    <Line label="Replies Meta charges for" value={num(now.charged)} />
                    <Line label="Estimated Meta cost" value={costText(now.cost, data.currency)} />
                  </dl>
                </section>
              </div>
            </div>
            <p className="text-xs text-muted">Days and hours are in {data.zone.replace(/_/g, ' ')} time. Older chats imported from your phone are not counted.</p>
          </div>
        )}
      </div>
    </CrmFrame>
  );
}

export function Tile({ label, value, note, href }: { label: string; value: string; note: ReactNode; href?: string }) {
  const body = (
    <>
      <dt className="text-xs font-bold text-muted">{label}</dt>
      <dd className="mt-1 text-2xl font-extrabold tracking-tight max-[380px]:text-xl">{value}</dd>
      <dd className="mt-1 text-xs text-muted">{note}</dd>
    </>
  );
  return href
    ? <div className={`${card} relative transition hover:brightness-[0.98] dark:hover:brightness-110`}>{body}<Link href={href} aria-label={`${label}: open chats`} className="absolute inset-0 rounded-3xl" /></div>
    : <div className={card}>{body}</div>;
}

/** Only in the browser: the server's clock would not match. */
function Since({ at }: { at: string }) {
  const [secs, setSecs] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setSecs(Math.max(0, (Date.now() - new Date(at).getTime()) / 1000));
    tick();
    const t = window.setInterval(tick, 30_000);
    return () => window.clearInterval(t);
  }, [at]);
  return <>{secs === null ? 'Open your chats' : `The longest: ${timeText(secs)}`}</>;
}

function Line({ label, value }: { label: string; value: string }) {
  return <div className="flex items-baseline justify-between gap-3 py-1.5"><dt className="min-w-0 text-soft">{label}</dt><dd className="shrink-0 font-bold tabular-nums">{value}</dd></div>;
}

export function Part({ label, n, of, fill }: { label: string; n: number; of: number; fill: string }) {
  return (
    <li>
      <div className="flex items-baseline justify-between gap-3 text-sm"><span className="text-soft">{label}</span><span className="font-bold tabular-nums">{num(n)} <span className="font-normal text-muted">({share(n, of)}%)</span></span></div>
      <div className="mt-1 h-2 overflow-hidden rounded-full bg-ink/10" aria-hidden="true"><span className="block h-full rounded-full" style={{ width: `${of ? (n / of) * 100 : 0}%`, background: fill }} /></div>
    </li>
  );
}

const Dot = ({ fill }: { fill: string }) => <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: fill }} aria-hidden="true" />;

function Messages({ data }: { data: Stats }) {
  const [table, setTable] = useState(false);
  const bars = useMemo(() => barsOf(data.list), [data.list]);
  const weekly = bars.length !== data.list.length;
  return (
    <section className={card}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2 className="text-base font-bold">Messages {weekly ? 'per week' : 'per day'}</h2>
        <button type="button" onClick={() => setTable((t) => !t)} aria-pressed={table} className="ml-auto rounded-full bg-surface px-3 py-1.5 text-xs font-bold text-soft transition hover:text-ink">{table ? 'Show chart' : 'Show numbers'}</button>
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-soft">
        {SERIES.map((s) => <li key={s.key} className="flex items-center gap-1.5"><Dot fill={s.fill} />{s.label} <span className="font-bold tabular-nums text-ink">{num(data.now[s.key])}</span></li>)}
      </ul>
      {table ? (
        <div className="mt-3 max-h-80 overflow-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-muted"><th className="py-1.5 pr-3 font-bold">{weekly ? 'Week' : 'Day'}</th>{SERIES.map((s) => <th key={s.key} className="px-2 py-1.5 text-right font-bold">{s.label}</th>)}</tr></thead>
            <tbody>{[...bars].reverse().map((b) => (
              <tr key={b.key}><th className="whitespace-nowrap py-1.5 pr-3 text-left font-normal text-soft">{b.label}</th>{SERIES.map((s) => <td key={s.key} className="px-2 py-1.5 text-right tabular-nums">{num(b[s.key])}</td>)}</tr>
            ))}</tbody>
          </table>
        </div>
      ) : (
        <Columns
          height={180}
          bars={bars.map((b) => ({
            key: b.key, label: b.label, title: b.long,
            parts: SERIES.map((s) => ({ label: s.label, fill: s.fill, n: b[s.key] })),
          }))}
          every={bars.length > 14 ? 7 : bars.length > 7 ? 3 : 1}
        />
      )}
    </section>
  );
}

function Hours({ hours }: { hours: number[] }) {
  return (
    <Columns
      height={140}
      every={6}
      bars={hours.map((n, h) => ({ key: String(h), label: hourText(h), title: `${hourText(h)} to ${hourText(h + 1)}`, parts: [{ label: 'From customers', fill: 'var(--s-in)', n }] }))}
    />
  );
}

interface Column { key: string; label: string; title: string; parts: { label: string; fill: string; n: number }[] }

/** Stacked columns. Pointing at one, a tap or the arrow keys show its numbers. */
function Columns({ bars, height, every }: { bars: Column[]; height: number; every: number }) {
  const [at, setAt] = useState<number | null>(null);
  const total = (b: Column) => b.parts.reduce((n, p) => n + p.n, 0);
  const max = niceMax(Math.max(0, ...bars.map(total)));
  const tip = at === null ? null : bars[at];
  const spot = at === null ? 0 : ((at + 0.5) / bars.length) * 100;
  return (
    <div className="mt-4 flex gap-2">
      <div className="flex shrink-0 flex-col justify-between text-right text-[11px] leading-none tabular-nums text-muted" style={{ height }} aria-hidden="true">
        <span>{num(max)}</span><span>{num(max / 2)}</span><span>0</span>
      </div>
      <div className="relative min-w-0 flex-1">
        <div className="pointer-events-none absolute inset-x-0 top-0 flex flex-col justify-between py-[5px]" style={{ height }} aria-hidden="true">
          {[0, 1, 2].map((i) => <span key={i} className="h-px bg-ink/10" />)}
        </div>
        <div
          role="group"
          tabIndex={0}
          aria-label={`Chart. ${tip ? `${tip.title}: ${tip.parts.map((p) => `${p.label} ${p.n}`).join(', ')}` : 'Use the arrow keys to read it.'}`}
          className="relative flex rounded-lg py-[5px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
          style={{ height }}
          onMouseLeave={() => setAt(null)}
          onBlur={() => setAt(null)}
          onKeyDown={(e) => {
            const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
            if (e.key === 'Escape') setAt(null);
            if (!step) return;
            e.preventDefault();
            setAt((i) => (i === null ? (step > 0 ? 0 : bars.length - 1) : Math.min(bars.length - 1, Math.max(0, i + step))));
          }}
        >
          {bars.map((b, i) => {
            const shown = b.parts.filter((p) => p.n > 0);
            return (
              <div key={b.key} onMouseEnter={() => setAt(i)} onClick={() => setAt(i)} className={`flex h-full min-w-0 flex-1 items-end justify-center rounded px-px transition-colors ${at === i ? 'bg-ink/[0.06]' : ''}`}>
                <div className="flex w-full max-w-6 flex-col-reverse gap-[2px]" style={{ height: `${(total(b) / max) * 100}%` }}>
                  {shown.map((p, k) => <span key={p.label} className={k === shown.length - 1 ? 'rounded-t-[4px]' : ''} style={{ flex: `${p.n} 1 0`, minHeight: 2, background: p.fill }} />)}
                </div>
              </div>
            );
          })}
        </div>
        <div className="mt-1.5 flex text-[11px] text-muted" aria-hidden="true">
          {bars.map((b, i) => <span key={b.key} className="relative h-4 min-w-0 flex-1">{i % every === 0 ? <span className={`absolute whitespace-nowrap ${i === 0 ? 'left-0' : 'left-1/2 -translate-x-1/2'}`}>{b.label}</span> : null}</span>)}
        </div>
        {tip ? (
          <div className="pointer-events-none absolute top-0 z-10 w-max max-w-[220px] rounded-2xl bg-ink px-3 py-2 text-xs text-paper shadow-lg" style={{ left: `${spot}%`, transform: `translate(${spot > 60 ? 'calc(-100% - 12px)' : '12px'}, 0)` }}>
            <p className="font-bold">{tip.title}</p>
            {tip.parts.map((p) => <p key={p.label} className="mt-0.5 flex items-center gap-1.5"><Dot fill={p.fill} />{p.label}<span className="ml-auto pl-3 font-bold tabular-nums">{num(p.n)}</span></p>)}
          </div>
        ) : null}
      </div>
    </div>
  );
}

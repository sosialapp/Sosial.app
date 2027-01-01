'use client';

/**
 * Leads as a board (p377, p378): one column per stage, all of them on the
 * screen. Where four columns do not fit there is one list with the stages on
 * top, so nobody has to swipe sideways. Drag a card on a computer, or use the
 * menu on it, which works on phones and with a keyboard.
 */

import Link from 'next/link';
import { useState } from 'react';
import { ArrowLeftRight, Coins } from '@/components/icons';
import { errorBox, Face, when } from '@/components/community/parts';
import CrmDialog from '@/components/crm/CrmDialog';
import { HeatButton, HeatPicker } from '@/components/crm/Heat';
import SaleDialog from '@/components/crm/SaleDialog';
import { boardLine, boardTime, money, moveOnBoard, personHref, shortTime, toDeal, type BoardRow, type CrmSettings, type Deal, type PeopleBoard } from '@/lib/crm';
import { followUpText, STAGES, type InboxTeammate, type Stage } from '@/lib/customerCards';
import { createClient } from '@/lib/supabase/client';

export const DOT: Record<Stage, string> = { new: '#4285E0', contacted: '#EBA313', interested: '#35A853', customer: '#12A08A', closed: '#9AA0A6' };
const EMPTY: Record<Stage, string> = {
  new: 'People who write to you or fill in your link page form show up here.',
  contacted: 'They move here by themselves when you answer.',
  interested: 'Move people here when they want to buy.',
  customer: 'Move people here when they paid.',
  closed: 'Nobody said no so far.',
};
const keyOf = (r: BoardRow) => `${r.channel_id}:${r.customer_key}`;

export default function LeadsBoard({ workspaceId, settings, team, board, stages, tab, leads, onTab, onChange, onReload, onOpen, onMore }: {
  workspaceId: string;
  settings: CrmSettings;
  team: InboxTeammate[];
  board: PeopleBoard;
  /** The columns, left to right. One alone uses the whole width. */
  stages: Stage[];
  /** The stage a narrow screen shows. */
  tab: Stage;
  /** Heat (p374) is open to this person. */
  leads: boolean;
  onTab: (s: Stage) => void;
  onChange: (b: PeopleBoard) => void;
  onReload: () => void;
  /** Someone without a chat: their card. */
  onOpen: (cardId: string) => void;
  onMore: () => void;
}) {
  const [dragging, setDragging] = useState<BoardRow | null>(null);
  const [over, setOver] = useState<Stage | null>(null);
  const [warm, setWarm] = useState<BoardRow | null>(null);
  /** On their way to Converted: what did they buy? */
  const [sale, setSale] = useState<{ row: BoardRow; deal: Deal | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const alone = stages.length === 1;

  const save = async (r: BoardRow, changes: Record<string, unknown>) => {
    setErr(null);
    const sb = createClient();
    const { error } = r.conversation_id
      ? await sb.rpc('save_customer_card', { p_conversation: r.conversation_id, p_changes: changes })
      : await sb.rpc('save_card', { p_card: r.card_id, p_changes: changes });
    if (error) setErr(error.message);
    onReload();
    return !error;
  };
  const put = (r: BoardRow, to: Stage) => {
    onChange(moveOnBoard(board, r, to));
    void save(r, { stage: to });
  };
  const move = async (r: BoardRow, to: Stage) => {
    if (r.stage === to) return;
    if (to !== 'customer') return put(r, to);
    // What they were going to buy is most likely what they paid for now.
    const open = settings.stages.filter((s) => s.kind === 'open').map((s) => s.id);
    const { data } = r.card_id
      ? await createClient().from('deals').select('id,stage_id,title,value,assigned_to,created_by,stage_at,closed_at,created_at,card_id,order_ref').eq('card_id', r.card_id).in('stage_id', open).order('stage_at', { ascending: false }).limit(1)
      : { data: null };
    const deal = data?.[0] as unknown as Deal | undefined;
    // Their shop writes that sale down once it is paid there.
    if (deal?.order_ref) return put(r, to);
    setSale({ row: r, deal: deal ? toDeal({ ...deal, conversation_id: r.conversation_id, channel_id: r.channel_id, platform: r.platform, person_name: r.person_name, person_avatar: r.person_avatar, heat: r.heat }) : null });
  };

  return (
    <div className="@container">
      {err ? <p className={`${errorBox} mb-3`} role="alert">{err}</p> : null}
      {alone ? null : (
        <div role="tablist" aria-label="Stage" className="mb-3 grid gap-1 rounded-3xl bg-surface p-1 @[660px]:hidden" style={{ gridTemplateColumns: `repeat(${stages.length}, minmax(0, 1fr))` }}>
          {stages.map((s) => (
            <button key={s} type="button" role="tab" aria-selected={tab === s} onClick={() => onTab(s)} className={`flex min-w-0 flex-col items-center rounded-[1.25rem] px-1 py-1.5 transition ${tab === s ? 'bg-ink text-paper' : 'text-soft hover:text-ink'}`}>
              <span className="flex items-center gap-1.5 text-base leading-tight font-bold tabular-nums"><span className="h-2 w-2 rounded-full" style={{ background: DOT[s] }} aria-hidden="true" />{(board.stages[s]?.total ?? 0).toLocaleString('en')}</span>
              <span className="max-w-full truncate text-[11px] font-bold">{STAGES.find((x) => x.value === s)?.label}</span>
            </button>
          ))}
        </div>
      )}
      <div className={alone ? '' : 'items-start gap-2.5 @[660px]:grid @[660px]:grid-cols-4'}>
        {stages.map((s) => {
          const col = board.stages[s];
          const rows = col?.rows ?? [];
          const total = col?.total ?? 0;
          const label = STAGES.find((x) => x.value === s)?.label ?? '';
          return (
            <section
              key={s}
              aria-label={label}
              onDragOver={(e) => {
                if (!dragging) return;
                e.preventDefault();
                if (over !== s) setOver(s);
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((o) => (o === s ? null : o));
              }}
              onDrop={(e) => {
                e.preventDefault();
                setOver(null);
                setDragging(null);
                if (dragging) void move(dragging, s);
              }}
              className={`min-w-0 rounded-3xl transition ${alone ? '' : `@[660px]:block @[660px]:p-1.5 ${tab === s ? '' : 'hidden'} ${over === s ? 'bg-accent-soft ring-2 ring-bolt' : '@[660px]:bg-surface/60'}`}`}
            >
              {alone ? null : (
                <header className="hidden min-h-9 items-center gap-2 px-2 pb-1 @[660px]:flex">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: DOT[s] }} aria-hidden="true" />
                  <h2 className="min-w-0 flex-1 truncate text-sm font-bold">{label}</h2>
                  <span className="text-xs tabular-nums text-muted">{total.toLocaleString('en')}</span>
                </header>
              )}
              {rows.length ? (
                <ul className={alone ? 'grid gap-2 @[520px]:grid-cols-2 @[900px]:grid-cols-3' : 'space-y-2'}>
                  {rows.map((r) => {
                    const name = r.person_name || 'Unknown';
                    const due = !!r.follow_up_at && new Date(r.follow_up_at).getTime() <= Date.now();
                    return (
                      <li
                        key={keyOf(r)}
                        draggable={!alone}
                        onDragStart={(e) => {
                          e.dataTransfer.effectAllowed = 'move';
                          e.dataTransfer.setData('text/plain', name);
                          setDragging(r);
                        }}
                        onDragEnd={() => {
                          setDragging(null);
                          setOver(null);
                        }}
                        className={`relative rounded-2xl border border-line-soft bg-card p-2.5 transition hover:shadow-[0_2px_14px_rgba(28,26,20,0.12)] ${alone ? '' : 'lg:cursor-grab'} ${dragging && keyOf(dragging) === keyOf(r) ? 'opacity-40' : ''}`}
                      >
                        <div className="flex min-h-7 items-center gap-2">
                          <Face name={r.person_name} avatar={r.person_avatar} platform={r.platform} size={28} tint={r.platform === 'whatsapp'} />
                          {/* The whole card opens the chat; the buttons on it stay on top. */}
                          <Link
                            href={personHref(r)}
                            draggable={false}
                            title={name}
                            onClick={(e) => {
                              if (r.conversation_id || e.metaKey || e.ctrlKey || e.shiftKey) return;
                              e.preventDefault();
                              if (r.card_id) onOpen(r.card_id);
                            }}
                            className="min-w-0 flex-1 truncate text-sm font-bold after:absolute after:inset-0 after:rounded-2xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-accent"
                          >
                            {name}
                          </Link>
                          {leads && s !== 'customer' ? <span className="relative z-[1] -my-1 -mr-2"><HeatButton heat={r.heat} name={name} onClick={() => setWarm(r)} /></span> : null}
                        </div>
                        <p className="mt-1 truncate text-[13px] text-soft">{boardLine(r)}</p>
                        <div className="mt-1 flex items-center gap-1.5">
                          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                            <span className="text-[11px] text-muted" title={boardTime(r, when)} suppressHydrationWarning>{shortTime(r, when)}</span>
                            {Number(r.value) > 0 ? <Money text={money(Number(r.value), settings.currency)} say={s === 'customer' ? 'paid' : 'not paid yet'} /> : null}
                            {r.follow_up_at ? <span suppressHydrationWarning title="Follow up" className={`rounded-full px-2 text-[11px] leading-5 font-bold ${due ? 'bg-[#fdf3d7] text-[#8a4b08] dark:bg-[#3a2e12] dark:text-[#fde9c0]' : 'bg-surface text-soft'}`}>{followUpText(r.follow_up_at)}</span> : null}
                          </div>
                          <span className="relative z-[1] -my-1 -mr-1 grid h-8 w-8 shrink-0 place-items-center self-end rounded-full text-faint transition focus-within:ring-2 focus-within:ring-accent/40 hover:bg-surface hover:text-ink" title="Move to another stage">
                            <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />
                            <select value={r.stage} onChange={(e) => void move(r, e.target.value as Stage)} aria-label={`Stage of ${name}`} className="absolute inset-0 cursor-pointer rounded-full text-base opacity-0">
                              {STAGES.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
                            </select>
                          </span>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : <p className={`text-xs leading-relaxed text-muted ${alone ? 'rounded-3xl bg-card px-4 py-10 text-center' : 'px-2 pt-1 pb-3 @max-[660px]:rounded-3xl @max-[660px]:bg-card @max-[660px]:px-4 @max-[660px]:py-10 @max-[660px]:text-center'}`}>{EMPTY[s]}</p>}
              {total > rows.length && rows.length > 0 ? (
                rows.length < 300
                  ? <button type="button" onClick={onMore} className="mt-2 flex h-9 w-full items-center justify-center rounded-full text-xs font-bold text-soft transition hover:bg-card hover:text-ink">Show more</button>
                  : <p className="px-2 py-2 text-xs text-muted">Showing 300. Use the search or the filter to find the others.</p>
              ) : null}
              {s === 'customer' && !alone && rows.length ? <p className="px-2 py-2 text-xs leading-relaxed text-muted">The last 30 days. Everyone who bought is in <Link href="/crm/customers" className="font-bold text-ink underline underline-offset-2">Customers</Link>.</p> : null}
            </section>
          );
        })}
      </div>
      {warm ? (
        <CrmDialog title={warm.person_name || 'Unknown'} busy={busy} onClose={() => setWarm(null)}>
          <div className="mt-3">
            <HeatPicker heat={warm.heat} busy={busy} onChange={(heat) => {
              const r = warm;
              setBusy(true);
              void save(r, { heat }).then((ok) => {
                setBusy(false);
                if (ok) setWarm((w) => (w ? { ...w, heat } : w));
              });
            }} />
          </div>
        </CrmDialog>
      ) : null}
      {sale ? (
        <SaleDialog
          workspaceId={workspaceId}
          settings={settings}
          team={team}
          deal={sale.deal}
          person={sale.row}
          paid
          onSkip={() => {
            put(sale.row, 'customer');
            setSale(null);
          }}
          onClose={() => setSale(null)}
          onSaved={onReload}
        />
      ) : null}
    </div>
  );
}

function Money({ text, say }: { text: string; say: string }) {
  return (
    <span title={say} className="inline-flex w-fit items-center gap-1 rounded-full border border-[#ead9a4] bg-[#fdf8e7] px-2 text-[11px] leading-5 font-bold tabular-nums text-[#7a5a10] dark:border-[#5a4a1c] dark:bg-[#2e2713] dark:text-[#f3d98a]">
      <Coins className="h-3 w-3" aria-hidden="true" />{text}<span className="sr-only"> {say}</span>
    </span>
  );
}

'use client';

/**
 * Customers (p378): people who bought. How often, how much, when last and
 * where they came from. A row opens their chat and card.
 */

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { LoaderCircle, Plus, ShoppingBag } from '@/components/icons';
import { Face, PaneEmpty, PillSelect, errorBox, when } from '@/components/community/parts';
import CrmFrame from '@/components/crm/CrmFrame';
import { SearchBox } from '@/components/crm/Leads';
import PersonDialog from '@/components/crm/PersonDialog';
import SaleDialog from '@/components/crm/SaleDialog';
import Pager from '@/components/ui/pager';
import { CURRENCIES, cameFrom, moneyWith, personHref, toBuyer, type BuyerRow, type BuyersPage, type BuyersShow, type CrmSettings } from '@/lib/crm';
import type { InboxTeammate } from '@/lib/customerCards';
import { providerMeta } from '@/lib/providers';
import { usePostgresChanges } from '@/lib/realtime';
import { createClient } from '@/lib/supabase/client';
import { X_INBOX } from '@/lib/xInbox';

const PAGE = 50;
const COLS = '@[660px]:grid @[660px]:grid-cols-[minmax(0,2fr)_minmax(0,1.5fr)_4rem_minmax(5rem,0.8fr)_minmax(4.5rem,0.7fr)] @[660px]:items-center @[660px]:gap-3';
const SHOWS: { value: BuyersShow; label: string; empty: string }[] = [
  { value: 'all', label: 'Everyone', empty: '' },
  { value: 'again', label: 'Bought again', empty: 'People with two sales or more show up here.' },
  { value: 'quiet', label: 'Quiet 60 days', empty: 'Customers who did not buy or write for 60 days show up here. A good group to say hello to.' },
];

export default function Customers({ workspaceId, settings, team, leads, person }: {
  workspaceId: string;
  settings: CrmSettings;
  team: InboxTeammate[];
  /** Heat and promotions (p374) are open to this person. */
  leads: boolean;
  /** The card to open first. */
  person?: string;
}) {
  const router = useRouter();
  const [data, setData] = useState<BuyersPage | null>(null);
  const [show, setShow] = useState<BuyersShow>('all');
  const [sort, setSort] = useState<'recent' | 'spent'>('recent');
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(person ?? null);
  /** Writing down a sale: for anyone, or for this customer. */
  const [sale, setSale] = useState<BuyerRow | 'new' | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(typed.trim());
      setPage(1);
    }, typed ? 300 : 0);
    return () => clearTimeout(t);
  }, [typed]);

  const seq = useRef(0);
  const load = useCallback(async () => {
    const run = ++seq.current;
    const { data: got, error } = await createClient().rpc('crm_buyers', {
      p_workspace: workspaceId, p_search: search || null, p_show: show, p_sort: sort, p_hide: X_INBOX ? null : 'x', p_limit: PAGE, p_offset: (page - 1) * PAGE,
    });
    if (run !== seq.current) return;
    setErr(error?.message ?? null);
    const p = got as BuyersPage | null;
    // The last person on a later page went away: back to the start.
    if (p && !p.rows.length && page > 1) return setPage(1);
    setData(p ? { ...p, rows: p.rows.map(toBuyer) } : { all: 0, again: 0, quiet: 0, rows: [] });
  }, [workspaceId, search, show, sort, page]);
  useEffect(() => {
    void load();
  }, [load]);
  usePostgresChanges({ table: 'customer_cards', filter: `workspace_id=eq.${workspaceId}`, debounceMs: 1000, onChange: () => void load() });
  usePostgresChanges({ table: 'deals', filter: `workspace_id=eq.${workspaceId}`, debounceMs: 500, onChange: () => void load() });

  const setCurrency = async (currency: string) => {
    if (currency === settings.currency) return;
    const { error } = await createClient().rpc('save_crm_settings', { p_workspace: workspaceId, p_currency: currency, p_stages: settings.stages.map(({ id, name }) => ({ id, name })) });
    if (error) return setErr(error.message);
    router.refresh();
  };

  const rows = data?.rows ?? [];
  const head = 'text-xs text-muted';
  return (
    <CrmFrame
      title="customers"
      actions={
        <>
          <SearchBox value={typed} placeholder="Search customers" className="w-56 max-lg:hidden" onChange={setTyped} />
          <button type="button" onClick={() => setSale('new')} aria-label="Add a sale" className="btn btn-bolt h-10 shrink-0 max-sm:w-10 max-sm:!px-0">
            <Plus className="h-4 w-4" aria-hidden="true" /><span className="max-sm:hidden">Add a sale</span>
          </button>
        </>
      }
    >
      <SearchBox value={typed} placeholder="Search customers" className="mb-3 lg:hidden" onChange={setTyped} />
      <div className="mb-3 flex flex-wrap items-center gap-1.5">
        {SHOWS.map((s) => (
          <button key={s.value} type="button" aria-pressed={show === s.value} onClick={() => { setShow(s.value); setPage(1); }} className={`inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-xs font-bold transition sm:px-3.5 ${show === s.value ? 'bg-ink text-paper' : 'bg-card text-soft hover:text-ink'}`}>
            {s.label}{data ? <span className="font-normal tabular-nums opacity-75">{data[s.value].toLocaleString('en')}</span> : null}
          </button>
        ))}
        <span className="ml-auto flex items-center gap-1.5">
          <PillSelect label="Sort customers" value={sort} active={sort === 'spent'} onChange={(v) => { setSort(v); setPage(1); }} options={[{ value: 'recent' as const, label: 'Last sale first' }, { value: 'spent' as const, label: 'Spent most first' }]} />
          {settings.can_manage ? <PillSelect label="Currency of your sales" value={settings.currency} onChange={(v) => void setCurrency(v)} options={[...new Set([settings.currency, ...CURRENCIES])].map((c) => ({ value: c, label: c.toUpperCase() }))} /> : null}
        </span>
      </div>
      {err ? <p className={`${errorBox} mb-3`} role="alert">{err}</p> : null}
      <div className="@container overflow-hidden rounded-3xl bg-card">
        {!data ? (
          <div className="grid min-h-60 place-items-center"><LoaderCircle className="h-5 w-5 animate-spin text-faint" aria-label="Loading" /></div>
        ) : !rows.length ? (
          <PaneEmpty icon={<ShoppingBag className="h-5 w-5" />} title={search ? 'Nobody matches' : data.all ? 'Nobody here now' : 'No customers yet'}>
            {search ? 'Try another name or number.' : data.all ? SHOWS.find((s) => s.value === show)?.empty : 'People who buy on your link page, or in a shop you connect in Apps, show up here by themselves. You can also move a lead to Converted, or add a sale.'}
          </PaneEmpty>
        ) : (
          <>
            <div aria-hidden="true" className={`hidden border-b border-line-soft px-4 py-2.5 ${COLS}`}>
              <span className={head}>Name</span><span className={head}>Came from</span><span className={`${head} text-right`}>Orders</span><span className={`${head} text-right`}>Spent</span><span className={`${head} text-right`}>Last</span>
            </div>
            <ul className="divide-y divide-line-soft">
              {rows.map((r) => {
                const name = r.person_name || 'Unknown';
                const from = cameFrom(r, providerMeta(r.platform).label);
                const last = when(r.bought_at);
                return (
                  <li key={r.card_id} className={`relative flex items-center gap-3 px-4 py-3 transition hover:bg-surface/60 ${COLS}`}>
                    <span className="flex min-w-0 flex-1 items-center gap-3">
                      <Face name={r.person_name} avatar={r.person_avatar} platform={r.platform} size={36} tint={r.platform === 'whatsapp'} />
                      <span className="min-w-0 flex-1">
                        <Link
                          href={personHref(r)}
                          onClick={(e) => {
                            // No chat to go to: the card opens on top of the list.
                            if (r.conversation_id || e.metaKey || e.ctrlKey || e.shiftKey) return;
                            e.preventDefault();
                            setOpen(r.card_id);
                          }}
                          className="block truncate text-sm font-bold after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-accent focus-visible:after:ring-inset"
                        >
                          {name}
                        </Link>
                        <span className="block truncate text-xs text-muted @[660px]:hidden">{r.orders ? `${r.orders} ${r.orders === 1 ? 'order' : 'orders'} · ` : ''}{from}</span>
                      </span>
                    </span>
                    <span className="truncate text-sm text-soft @max-[660px]:hidden" title={from}>{from}</span>
                    <span className="text-right text-sm tabular-nums text-soft @max-[660px]:hidden">{r.orders || ''}</span>
                    <span className="shrink-0 text-right">
                      {r.orders
                        ? <span className="text-sm font-bold tabular-nums">{moneyWith(r.spent, settings.currency, r.other)}</span>
                        : <button type="button" onClick={() => setSale(r)} className="relative z-[1] -my-1 rounded-full bg-surface px-3 py-1.5 text-xs font-bold text-soft transition hover:text-ink">Add sale</button>}
                      <span className="block text-xs text-muted @[660px]:hidden" suppressHydrationWarning>{last}</span>
                    </span>
                    <span className="text-right text-xs text-muted @max-[660px]:hidden" suppressHydrationWarning>{last}</span>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
      <Pager page={page} pageSize={PAGE} total={data?.[show] ?? 0} onPage={setPage} className="mt-3" />
      {sale ? <SaleDialog workspaceId={workspaceId} settings={settings} team={team} deal={null} person={sale === 'new' ? null : sale} onClose={() => setSale(null)} onSaved={() => void load()} /> : null}
      {open ? <PersonDialog key={open} workspaceId={workspaceId} cardId={open} team={team} leads={leads} onClose={() => setOpen(null)} onChanged={() => void load()} /> : null}
    </CrmFrame>
  );
}

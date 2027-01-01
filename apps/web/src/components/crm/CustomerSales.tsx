'use client';

/** What the person in an open chat bought, or may buy, on their card (p360, p378). */

import { useCallback, useEffect, useRef, useState } from 'react';
import { ExternalLink, Plus } from '@/components/icons';
import { when } from '@/components/community/parts';
import SaleDialog, { type SalePerson } from '@/components/crm/SaleDialog';
import { agoText, currencyForCountry, money, moneyWith, otherMoney, sum, toDeal, type CrmSettings, type Deal } from '@/lib/crm';
import type { InboxTeammate } from '@/lib/customerCards';
import { usePostgresChanges } from '@/lib/realtime';
import { createClient } from '@/lib/supabase/client';

function SaleRow({ href, title, text, money: amount, state }: { href?: string | null; title: string; text: string; money: string; state?: 'open' | 'won' | 'lost' }) {
  const inner = (
    <>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-bold">{title}</span>
        <span className={`block truncate text-xs ${state === 'open' ? 'text-[#8a4b08] dark:text-[#fde9c0]' : 'text-muted'}`}>{text}</span>
      </span>
      <span className={`shrink-0 text-xs font-bold tabular-nums ${state === 'lost' ? 'text-muted line-through' : ''}`}>{amount}</span>
    </>
  );
  const look = 'flex items-center gap-2 rounded-2xl bg-surface px-3 py-2';
  return href && /^https:\/\//.test(href)
    ? <a href={href} target="_blank" rel="noreferrer" title="Open this order in your shop" className={`${look} transition hover:ring-1 hover:ring-line`}>{inner}<ExternalLink className="h-3.5 w-3.5 shrink-0 text-faint" aria-hidden="true" /></a>
    : <div className={look}>{inner}</div>;
}

export default function CustomerSales({ workspaceId, cardId, person, team, onSaved }: {
  workspaceId: string;
  /** Null until something was saved about this person; their first sale makes the card. */
  cardId: string | null;
  person: SalePerson;
  team: InboxTeammate[];
  onSaved: () => void;
}) {
  const [settings, setSettings] = useState<CrmSettings | null>(null);
  const [deals, setDeals] = useState<Deal[]>([]);
  const [editing, setEditing] = useState<Deal | 'new' | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    // Only counts when this chat is the very first use of the CRM.
    const region = typeof navigator === 'undefined' ? null : navigator.language.split('-')[1];
    void createClient().rpc('open_crm', { p_workspace: workspaceId, p_currency: currencyForCountry(region) }).then(({ data, error }) => {
      if (!live) return;
      if (error) setErr(error.message);
      else setSettings(data as CrmSettings);
    });
    return () => {
      live = false;
    };
  }, [workspaceId]);

  const seq = useRef(0);
  const load = useCallback(async () => {
    const run = ++seq.current;
    if (!cardId) return setDeals([]);
    const { data, error } = await createClient()
      .from('deals')
      .select('id,stage_id,title,value,amount,currency,order_id,order_ref,order_url,assigned_to,created_by,stage_at,closed_at,created_at,card_id')
      .eq('card_id', cardId)
      .order('stage_at', { ascending: false })
      .limit(50);
    if (run !== seq.current) return;
    if (error) return setErr(error.message);
    setDeals(((data ?? []) as Omit<Deal, keyof SalePerson | 'heat'>[]).map((d) => toDeal({ ...d, ...person, heat: null } as Deal)));
    // person: the same chat for as long as this card is open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardId]);
  useEffect(() => {
    void load();
  }, [load]);
  usePostgresChanges({ table: 'deals', filter: `card_id=eq.${cardId}`, enabled: !!cardId, onChange: () => void load() });

  const kind = (d: Deal) => settings?.stages.find((s) => s.id === d.stage_id)?.kind;
  const paid = deals.filter((d) => kind(d) === 'won');
  const total = sum(paid);
  const other = settings ? otherMoney(paid, settings.currency) : [];
  return (
    <section>
      <div className="flex items-center gap-2">
        <p className="text-[11px] font-bold uppercase tracking-wide text-faint">Sales</p>
        {settings ? (
          <button type="button" onClick={() => setEditing('new')} className="ml-auto inline-flex items-center gap-1 rounded-full border border-line px-2.5 py-1 text-xs font-bold text-soft transition hover:border-ink hover:text-ink">
            <Plus className="h-3 w-3" aria-hidden="true" />Add a sale
          </button>
        ) : null}
      </div>
      {err ? <p className="mt-2 text-xs text-[#9F2F2D] dark:text-[#f2a8a8]">{err}</p> : null}
      {settings && (total || other.length) ? <p className="mt-1 text-sm text-soft">Spent <b className="tabular-nums text-ink">{moneyWith(total, settings.currency, other)}</b> so far</p> : null}
      {settings && deals.length ? (
        <ul className="mt-2 space-y-1.5">
          {deals.map((d) => (
            <li key={d.id}>
              {d.order_ref ? (
                // An order in their shop: it is changed there, never here.
                <SaleRow href={d.order_url} title={d.title} text={`Order ${d.order_ref}, ${kind(d) === 'won' ? `paid${d.closed_at ? ` ${agoText(when(d.closed_at))}` : ''}` : kind(d) === 'lost' ? 'cancelled or money given back' : 'not paid yet'}`} money={money(d.amount ?? d.value, d.currency ?? settings.currency)} state={kind(d)} />
              ) : d.order_id ? (
                // Paid by card on the link page: Stripe says what it was, so nobody changes it here.
                <div className="flex items-center gap-2 rounded-2xl bg-surface px-3 py-2">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-bold">{d.title}</span>
                    <span className="block truncate text-xs text-muted">{kind(d) === 'won' ? `Paid on your link page${d.closed_at ? ` ${agoText(when(d.closed_at))}` : ''}` : 'Money given back'}</span>
                  </span>
                  <span className={`shrink-0 text-xs font-bold tabular-nums ${kind(d) === 'won' ? '' : 'text-muted line-through'}`}>{money(d.amount ?? d.value, d.currency ?? settings.currency)}</span>
                </div>
              ) : <button type="button" onClick={() => setEditing(d)} className="flex w-full items-center gap-2 rounded-2xl bg-surface px-3 py-2 text-left transition hover:ring-1 hover:ring-line">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-bold">{d.title}</span>
                  <span className="block truncate text-xs text-muted">{kind(d) === 'won' ? `Paid${d.closed_at ? ` ${agoText(when(d.closed_at))}` : ''}` : kind(d) === 'lost' ? 'Did not buy' : 'Not paid yet'}</span>
                </span>
                <span className="shrink-0 text-xs font-bold tabular-nums">{money(d.value, settings.currency)}</span>
              </button>}
            </li>
          ))}
        </ul>
      ) : null}
      {editing && settings ? (
        <SaleDialog
          workspaceId={workspaceId}
          settings={settings}
          team={team}
          deal={editing === 'new' ? null : editing}
          person={person}
          onClose={() => setEditing(null)}
          onSaved={() => {
            void load();
            onSaved();
          }}
        />
      ) : null}
    </section>
  );
}

'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { LoaderCircle, MessageCircle, Trash2, X } from '@/components/icons';
import { Face, errorBox } from '@/components/community/parts';
import CrmDialog, { fieldLabel, fieldText } from '@/components/crm/CrmDialog';
import { chatHref, parseAmount, type CrmSettings, type CustomerRow, type Deal, type PeoplePage } from '@/lib/crm';
import type { InboxTeammate } from '@/lib/customerCards';
import { providerMeta } from '@/lib/providers';
import { createClient } from '@/lib/supabase/client';
import { X_INBOX } from '@/lib/xInbox';

export interface SalePerson {
  /** Null: from a list, never wrote; then card_id says who. */
  conversation_id: string | null;
  card_id?: string | null;
  /** Null: from the link page (p380). */
  channel_id: string | null;
  platform: string;
  person_name: string | null;
  person_avatar: string | null;
}

/** What a sale is called when nobody wrote what it was. */
export const NO_TITLE = 'Sale';

/**
 * A sale (p360, p378): who, what for, how much, and if they paid. The database
 * keeps it as a deal: not paid is an open one, paid is won. Only what changed is sent.
 */
export default function SaleDialog({ workspaceId, settings, team, deal, person: fixed = null, paid = false, onSkip, onClose, onSaved }: {
  workspaceId: string;
  settings: CrmSettings;
  team: InboxTeammate[];
  /** Null makes a new one. */
  deal: Deal | null;
  /** Opened from this person: the sale is theirs. */
  person?: SalePerson | null;
  /** Start on Paid, also for one that was not paid yet. */
  paid?: boolean;
  /** They bought, but nobody wants to write down what. */
  onSkip?: () => void;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [title, setTitle] = useState(deal && deal.title !== NO_TITLE ? deal.title : '');
  const [value, setValue] = useState(deal && deal.value ? String(deal.value) : '');
  const was = settings.stages.find((s) => s.id === deal?.stage_id)?.kind ?? null;
  const [state, setState] = useState<'open' | 'won' | 'lost'>(paid ? 'won' : was ?? 'won');
  // Not paid stays in the open stage it is in.
  const stage = (state === was ? deal?.stage_id : settings.stages.find((s) => s.kind === state)?.id) ?? '';
  const [assigned, setAssigned] = useState(deal?.assigned_to ?? '');
  const existing: SalePerson | null = deal?.card_id && deal.platform
    ? { conversation_id: deal.conversation_id, card_id: deal.card_id, channel_id: deal.channel_id, platform: deal.platform, person_name: deal.person_name, person_avatar: deal.person_avatar }
    : null;
  const [person, setPerson] = useState<SalePerson | null>(existing ?? fixed);
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // Who can take it: people with this customer's channel, or anyone in the inbox.
  const people = useMemo(() => {
    const seen = new Map<string, InboxTeammate>();
    for (const p of team) if (!person || p.channel_id === person.channel_id) seen.set(p.user_id, p);
    return [...seen.values()];
  }, [team, person]);
  const me = team.find((p) => p.is_me);
  const canDelete = !!deal && (deal.created_by === me?.user_id || settings.can_manage);

  const save = async () => {
    if (busy) return;
    const amount = parseAmount(value);
    if (!person) return setErr('Pick who it is for.');
    if (amount === null || (!amount && !deal)) return setErr('Write the amount as a number, like 1400 or 1400.50.');
    const name = title.trim() || NO_TITLE;
    const changes: Record<string, unknown> = {};
    if (!deal || name !== deal.title) changes.title = name;
    if (!deal || amount !== deal.value) changes.value = amount;
    if (!deal || stage !== deal.stage_id) changes.stage_id = stage;
    if ((deal?.assigned_to ?? '') !== assigned) changes.assigned_to = assigned || null;
    const other = person && (person.conversation_id !== existing?.conversation_id || person.card_id !== existing?.card_id) ? person : null;
    const conversation = other?.conversation_id ?? null;
    const card = other && !conversation ? other.card_id : null;
    if (deal && !other && !Object.keys(changes).length) return onClose();
    setBusy('save');
    setErr(null);
    const saved = { p_workspace: workspaceId, p_deal: deal?.id ?? null, p_changes: changes };
    const { error } = card
      ? await createClient().rpc('save_card_deal', { ...saved, p_card: card })
      : await createClient().rpc('save_deal', { ...saved, p_conversation: conversation });
    setBusy(null);
    if (error) return setErr(error.message);
    onSaved();
    onClose();
  };

  const remove = async () => {
    if (!deal || busy || !window.confirm('Delete this sale? This can\'t be undone.')) return;
    setBusy('delete');
    setErr(null);
    const { error } = await createClient().rpc('delete_deal', { p_deal: deal.id });
    setBusy(null);
    if (error) return setErr(error.message);
    onSaved();
    onClose();
  };

  return (
    <CrmDialog
      title={onSkip ? 'What did they buy?' : deal ? 'Sale' : 'Add a sale'}
      busy={!!busy}
      onClose={onClose}
      onSubmit={() => void save()}
      foot={
        <>
          {onSkip ? <button type="button" onClick={onSkip} disabled={!!busy} className="btn btn-ghost">Skip</button> : null}
          {canDelete && !onSkip ? (
            <button type="button" onClick={() => void remove()} disabled={!!busy} aria-label="Delete sale" title="Delete sale" className="grid h-10 w-10 place-items-center rounded-full text-soft transition hover:bg-[#fde8e8] hover:text-[#b42318]">
              {busy === 'delete' ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Trash2 className="h-4 w-4" aria-hidden="true" />}
            </button>
          ) : null}
          {existing?.conversation_id && !fixed ? (
            <Link href={chatHref(existing.conversation_id)} className="btn btn-ghost"><MessageCircle className="h-4 w-4" aria-hidden="true" />Chat</Link>
          ) : null}
          <button type="submit" disabled={!!busy} className="btn btn-bolt ml-auto min-w-24">
            {busy === 'save' ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
            {deal || onSkip ? 'Save' : 'Add sale'}
          </button>
        </>
      }
    >
      <div className="mt-3">
        <span className={fieldLabel}>Who</span>
        {person ? (
          <div className="flex items-center gap-2.5 rounded-2xl bg-surface p-2 pr-1.5">
            <Face name={person.person_name} avatar={person.person_avatar} platform={person.platform} size={36} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-bold">{person.person_name || 'Unknown'}</span>
              <span className="block truncate text-[11px] text-muted">{providerMeta(person.platform).label}</span>
            </span>
            {!fixed && !existing ? (
              <button type="button" onClick={() => setPerson(null)} aria-label="Pick someone else" className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-soft transition hover:bg-card hover:text-ink">
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            ) : null}
          </div>
        ) : (
          <PersonPicker workspaceId={workspaceId} onPick={setPerson} />
        )}
      </div>
      <div className="mt-3 grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] gap-3">
        <label className="block min-w-0">
          <span className={fieldLabel}>Amount in {settings.currency.toUpperCase()}</span>
          <input data-first value={value} onChange={(e) => setValue(e.target.value)} inputMode="decimal" maxLength={18} placeholder="120" className={fieldText} />
        </label>
        <label className="block min-w-0">
          <span className={fieldLabel}>What for (optional)</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} placeholder="50 gift boxes" className={fieldText} />
        </label>
      </div>
      {onSkip ? null : (
        <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Did they pay?">
          {([['won', 'Paid'], ['open', 'Not paid yet'], ...(deal ? [['lost', 'Did not buy']] : [])] as ['won' | 'open' | 'lost', string][]).map(([v, label]) => (
            <button key={v} type="button" aria-pressed={state === v} onClick={() => setState(v)} className={`rounded-full border px-4 py-2 text-xs font-bold transition ${state === v ? 'border-accent bg-accent-soft text-ink' : 'border-line text-soft hover:border-ink hover:text-ink'}`}>{label}</button>
          ))}
        </div>
      )}
      {people.length > 1 ? (
        <label className="mt-3 block">
          <span className={fieldLabel}>Assigned to</span>
          <select value={assigned} onChange={(e) => setAssigned(e.target.value)} className={fieldText}>
            <option value="">Nobody</option>
            {assigned && !people.some((p) => p.user_id === assigned) ? <option value={assigned}>Teammate without this channel</option> : null}
            {people.map((p) => <option key={p.user_id} value={p.user_id}>{p.name || 'Teammate'}{p.is_me ? ' (you)' : ''}</option>)}
          </select>
        </label>
      ) : null}
      {err ? <p className={`${errorBox} mt-3`} role="alert">{err}</p> : null}
    </CrmDialog>
  );
}

/** Finds someone by name or number. */
function PersonPicker({ workspaceId, onPick }: { workspaceId: string; onPick: (p: SalePerson) => void }) {
  const [text, setText] = useState('');
  const [rows, setRows] = useState<CustomerRow[]>([]);
  const [asked, setAsked] = useState(false);
  const seq = useRef(0);
  useEffect(() => {
    const run = ++seq.current;
    if (!text.trim()) {
      setRows([]);
      setAsked(false);
      return;
    }
    const t = setTimeout(async () => {
      const { data } = await createClient().rpc('crm_people', { p_workspace: workspaceId, p_rules: { search: text.trim() }, p_hide: X_INBOX ? null : 'x', p_limit: 5 });
      if (run !== seq.current) return;
      setRows((data as PeoplePage | null)?.rows ?? []);
      setAsked(true);
    }, 250);
    return () => clearTimeout(t);
  }, [text, workspaceId]);
  return (
    <div>
      <input data-first value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} maxLength={60} placeholder="Search a name" aria-label="Find who it is for" autoComplete="off" className={fieldText} />
      {rows.length ? (
        <ul className="mt-1.5 max-h-52 overflow-y-auto rounded-2xl bg-surface p-1">
          {rows.map((r) => (
            <li key={`${r.channel_id}:${r.customer_key}`}>
              <button type="button" onClick={() => onPick(r)} className="flex w-full items-center gap-2.5 rounded-full p-1.5 text-left transition hover:bg-card">
                <Face name={r.person_name} avatar={r.person_avatar} platform={r.platform} size={30} />
                <span className="min-w-0 flex-1 truncate text-sm font-bold">{r.person_name || 'Unknown'}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : asked ? <p className="mt-1.5 text-xs text-muted">Nobody with that name.</p> : null}
    </div>
  );
}

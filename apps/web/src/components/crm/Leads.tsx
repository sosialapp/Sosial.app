'use client';

/**
 * Leads (p378): people who did not buy yet, on a board that fits the screen.
 * Whoever wrote to a channel or filled in a link page form (p380) is here by
 * themselves, people from a list too (p374). Buyers go on to the Customers page. A group is a saved filter.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, LoaderCircle, Pencil, Plus, Search, Settings2, Users, X } from '@/components/icons';
import { PaneEmpty, errorBox } from '@/components/community/parts';
import AddPerson from '@/components/crm/AddPerson';
import CrmFrame from '@/components/crm/CrmFrame';
import GroupDialog from '@/components/crm/GroupDialog';
import ImportDialog, { type WaNumber } from '@/components/crm/ImportDialog';
import LeadFilter from '@/components/crm/LeadFilter';
import LeadsBoard from '@/components/crm/LeadsBoard';
import PersonDialog from '@/components/crm/PersonDialog';
import type { CrmSettings, PeopleBoard } from '@/lib/crm';
import type { InboxTeammate, Stage } from '@/lib/customerCards';
import { cleanRules, rulesText, sameRules, type CrmGroup, type Rules } from '@/lib/leads';
import { usePostgresChanges } from '@/lib/realtime';
import { createClient } from '@/lib/supabase/client';
import { X_INBOX } from '@/lib/xInbox';

/** People per column, and how many more each time. */
const PER = 30;
/** Converted shows who bought lately; all of them are on Customers. */
const WON_DAYS = 30;
const LEADS: Stage[] = ['new', 'contacted', 'interested', 'customer'];
const SAID_NO: Stage[] = ['closed'];
const round = 'inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-full border px-3.5 text-sm font-bold transition';

/** The search box of Leads and Customers. */
export function SearchBox({ value, placeholder, className = '', onChange }: { value: string; placeholder: string; className?: string; onChange: (v: string) => void }) {
  return (
    <label className={`flex h-10 min-w-0 items-center gap-2 rounded-full border border-line bg-card px-3.5 focus-within:ring-2 focus-within:ring-accent/40 ${className}`}>
      <Search className="h-4 w-4 shrink-0 text-faint" aria-hidden="true" />
      <input type="search" value={value} onChange={(e) => onChange(e.target.value)} maxLength={60} placeholder={placeholder} aria-label={placeholder} className="min-w-0 flex-1 bg-transparent text-base text-ink placeholder:text-faint focus:outline-none lg:text-sm [&::-webkit-search-cancel-button]:hidden" />
      {value ? <button type="button" onClick={() => onChange('')} aria-label="Clear search" className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-faint hover:bg-surface hover:text-ink"><X className="h-3.5 w-3.5" aria-hidden="true" /></button> : null}
    </label>
  );
}

export default function Leads({ workspaceId, settings, team, leads, numbers, person }: {
  workspaceId: string;
  settings: CrmSettings;
  team: InboxTeammate[];
  /** Heat, groups, lists and promotions (p374) are open to this person. */
  leads: boolean;
  /** Your WhatsApp numbers. */
  numbers: WaNumber[];
  /** The card to open first. */
  person?: string;
}) {
  const [board, setBoard] = useState<PeopleBoard | null>(null);
  const [per, setPer] = useState(PER);
  const [tab, setTab] = useState<Stage>('new');
  /** Looking at who is not interested. */
  const [no, setNo] = useState(false);
  const [tags, setTags] = useState<string[]>([]);
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [rules, setRules] = useState<Rules>({});
  const [groups, setGroups] = useState<CrmGroup[]>([]);
  const [groupId, setGroupId] = useState<string | null>(null);
  const [byHeat, setByHeat] = useState(false);
  const [dialog, setDialog] = useState<'filter' | 'group' | 'new-group' | 'add' | 'import' | null>(null);
  const [open, setOpen] = useState<string | null>(person ?? null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setSearch(typed.trim()), typed ? 300 : 0);
    return () => clearTimeout(t);
  }, [typed]);

  const seq = useRef(0);
  const load = useCallback(async () => {
    const run = ++seq.current;
    const sb = createClient();
    const [list, used] = await Promise.all([
      sb.rpc('crm_people_board', { p_workspace: workspaceId, p_rules: { ...rules, search }, p_sort: byHeat ? 'heat' : 'recent', p_hide: X_INBOX ? null : 'x', p_per: per, p_won_days: WON_DAYS }),
      sb.rpc('crm_tags', { p_workspace: workspaceId }),
    ]);
    if (run !== seq.current) return;
    setErr(list.error?.message ?? null);
    if (used.data) setTags((used.data as { tag: string }[]).map((t) => t.tag));
    setBoard((list.data as PeopleBoard | null) ?? { total: 0, promo: 0, stages: {} });
  }, [workspaceId, search, rules, byHeat, per]);
  useEffect(() => {
    void load();
  }, [load]);
  // A list arrives a thousand cards at a time.
  usePostgresChanges({ table: 'customer_cards', filter: `workspace_id=eq.${workspaceId}`, debounceMs: 1000, onChange: () => void load() });
  usePostgresChanges({ table: 'conversations', filter: `workspace_id=eq.${workspaceId}`, debounceMs: 1500, onChange: () => void load() });

  const loadGroups = useCallback(async () => {
    const { data } = await createClient().from('crm_groups').select('id,name,rules').eq('workspace_id', workspaceId).order('created_at');
    if (data) setGroups(data as CrmGroup[]);
  }, [workspaceId]);
  useEffect(() => {
    if (leads) void loadGroups();
  }, [leads, loadGroups]);

  const change = (r: Rules) => {
    const next = cleanRules(r);
    setRules(next);
    if (!Object.keys(next).length) setGroupId(null);
  };
  const pickGroup = (g: CrmGroup | null) => {
    setGroupId(g?.id ?? null);
    change(g?.rules ?? {});
  };
  const group = groups.find((g) => g.id === groupId) ?? null;
  const picked = Object.keys(rules).length > 0;
  const describe = useMemo(() => (r: Rules) => rulesText(r, (id) => numbers.find((x) => x.id === id)?.name), [numbers]);
  const canAdd = leads && settings.can_manage && numbers.length > 0;

  const saidNo = board?.stages.closed?.total ?? 0;
  const seeing = no ? saidNo : LEADS.reduce((n, s) => n + (board?.stages[s]?.total ?? 0), 0);
  /** The way back from a wrong list: only people who never wrote and have no sale. */
  const takeOut = async () => {
    if (!board || !window.confirm(`Take ${board.total.toLocaleString('en')} ${board.total === 1 ? 'person' : 'people'} out of your leads? Their notes go too. People with a sale stay.`)) return;
    const { error } = await createClient().rpc('crm_remove_people', { p_workspace: workspaceId, p_rules: { ...rules, search } });
    if (error) return setErr(error.message);
    void load();
  };

  return (
    <CrmFrame
      title="leads"
      actions={
        <>
          <SearchBox value={typed} placeholder={leads ? 'Search name or number' : 'Search a name'} className="w-56 max-lg:hidden" onChange={setTyped} />
          <button type="button" onClick={() => setDialog('filter')} aria-label="Filter" className={`${round} max-sm:w-10 max-sm:px-0 ${picked || byHeat ? 'border-ink bg-card text-ink' : 'border-line bg-card text-soft hover:border-ink hover:text-ink'}`}>
            <Settings2 className="h-4 w-4" aria-hidden="true" /><span className="max-sm:hidden">Filter</span>
          </button>
          {canAdd ? (
            <button type="button" onClick={() => setDialog('add')} aria-label="Add someone" className="btn btn-bolt h-10 shrink-0 max-sm:w-10 max-sm:!px-0">
              <Plus className="h-4 w-4" aria-hidden="true" /><span className="max-sm:hidden">Add</span>
            </button>
          ) : null}
        </>
      }
    >
      <SearchBox value={typed} placeholder={leads ? 'Search name or number' : 'Search a name'} className="mb-3 lg:hidden" onChange={setTyped} />
      {err ? <p className={`${errorBox} mb-3`} role="alert">{err}</p> : null}
      {picked ? (
        <div className="mb-3 flex flex-wrap items-center gap-1.5">
          <span className="inline-flex min-h-9 max-w-full items-center gap-1 rounded-full bg-ink py-1 pr-1 pl-3.5 text-xs font-bold text-paper">
            <span className="min-w-0 truncate" title={describe(rules)}>{group && sameRules(group.rules, rules) ? group.name : describe(rules)}</span>
            <button type="button" onClick={() => pickGroup(null)} aria-label="Show everyone again" className="grid h-7 w-7 shrink-0 place-items-center rounded-full transition hover:bg-paper/20"><X className="h-3.5 w-3.5" aria-hidden="true" /></button>
          </span>
          {group ? (
            <button type="button" onClick={() => setDialog('group')} aria-label={`Change the group ${group.name}`} title="Change this group" className="inline-flex h-9 items-center gap-1.5 rounded-full bg-card px-3 text-xs font-bold text-soft transition hover:text-ink">
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />{sameRules(group.rules, rules) ? null : `Save in ${group.name}`}
            </button>
          ) : null}
          {rules.chat === 'never' && settings.can_manage && board?.total ? <button type="button" onClick={() => void takeOut()} className="h-9 rounded-full px-3 text-xs font-bold text-soft underline underline-offset-2 transition hover:text-ink">Take them out</button> : null}
        </div>
      ) : null}
      {no ? (
        <div className="mb-3 flex items-center gap-2">
          <button type="button" onClick={() => setNo(false)} className="inline-flex h-9 items-center gap-1.5 rounded-full bg-card px-3.5 text-xs font-bold text-soft transition hover:text-ink"><ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />Back to leads</button>
          <h2 className="text-sm font-bold">Not interested <span className="font-normal text-muted tabular-nums">{saidNo.toLocaleString('en')}</span></h2>
        </div>
      ) : null}
      {!board ? (
        <div className="grid min-h-60 place-items-center rounded-3xl bg-card"><LoaderCircle className="h-5 w-5 animate-spin text-faint" aria-label="Loading" /></div>
      ) : !seeing && !no && (picked || search) ? (
        <div className="rounded-3xl bg-card"><PaneEmpty icon={<Users className="h-5 w-5" />} title="Nobody matches">Try other words or another filter.</PaneEmpty></div>
      ) : (
        <LeadsBoard
          workspaceId={workspaceId}
          settings={settings}
          team={team}
          board={board}
          stages={no ? SAID_NO : LEADS}
          tab={tab}
          leads={leads}
          onTab={setTab}
          onChange={setBoard}
          onReload={() => void load()}
          onOpen={setOpen}
          onMore={() => setPer((n) => n + PER)}
        />
      )}
      {!no && saidNo ? <button type="button" onClick={() => setNo(true)} className="mt-3 h-9 rounded-full px-3 text-xs font-bold text-soft transition hover:bg-card hover:text-ink">Not interested <span className="font-normal text-muted tabular-nums">{saidNo.toLocaleString('en')}</span></button> : null}

      {dialog === 'filter' ? (
        <LeadFilter
          rules={rules} tags={tags} groups={groups} leads={leads} promotions={numbers.length > 0} byHeat={byHeat} describe={describe}
          onRules={change} onGroup={pickGroup} onSort={setByHeat} onSave={() => setDialog('new-group')} onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog === 'add' ? <AddPerson numbers={numbers} onList={() => setDialog('import')} onClose={() => setDialog(null)} onDone={() => void load()} /> : null}
      {dialog === 'import' ? <ImportDialog numbers={numbers} onClose={() => setDialog(null)} onDone={() => void load()} /> : null}
      {dialog === 'group' || dialog === 'new-group' ? (
        <GroupDialog
          workspaceId={workspaceId}
          group={dialog === 'group' ? group : null}
          rules={rules}
          describe={describe}
          onClose={() => setDialog(null)}
          onSaved={(g) => {
            setDialog(null);
            pickGroup(g);
            void loadGroups();
          }}
        />
      ) : null}
      {open ? <PersonDialog key={open} workspaceId={workspaceId} cardId={open} team={team} leads={leads} onClose={() => setOpen(null)} onChanged={() => void load()} /> : null}
    </CrmFrame>
  );
}

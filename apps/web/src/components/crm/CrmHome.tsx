'use client';

/**
 * CRM Home (p378): one list of who needs you now, most urgent first. Chats a
 * network is about to close, then follow-ups, then everyone who waits, new
 * people from the link page (p380), shop orders without their money (p381), and
 * people who did not pay for a week.
 */

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, LoaderCircle } from '@/components/icons';
import { Face, errorBox, when } from '@/components/community/parts';
import CrmFrame from '@/components/crm/CrmFrame';
import { BrandIcon } from '@/components/BrandIcon';
import { ShopMark } from '@/components/crm/ShopMark';
import { useDeals } from '@/components/crm/useDeals';
import { agoText, chatHref, daysIn, dealNumbers, linkText, money, moneyWith, personHref, quietDeals, saidText, shortTime, unpaidOrders, toCustomer, type BoardRow, type CrmSettings, type CustomerRow, type PeopleBoard, type PeoplePage } from '@/lib/crm';
import { shopProblem, type CrmApps, type CrmShop } from '@/lib/crmShops';
import { followUpText, replyClosesAt, replyWindowNote } from '@/lib/customerCards';
import { usePostgresChanges } from '@/lib/realtime';
import { createClient } from '@/lib/supabase/client';
import { problemOf, type WhatsappOverview } from '@/lib/whatsapp';
import { X_INBOX } from '@/lib/xInbox';

interface WaitingRow {
  id: string;
  platform: string;
  participant_name: string | null;
  participant_avatar: string | null;
  last_in_at: string | null;
  waiting_since: string | null;
}

/** Rows shown before the page points at the full list. */
const SHOWN = 12;

interface Todo {
  key: string;
  name: string;
  avatar: string | null;
  platform?: string;
  text: string;
  mark: string;
  urgent: boolean;
  href: string;
  /** Reply is the button to press; Open is a look. */
  action: 'Reply' | 'Open';
}

export default function CrmHome({ workspaceId, settings, whatsapp = false }: {
  workspaceId: string;
  settings: CrmSettings;
  /** The WhatsApp page is open to this person (p364). */
  whatsapp?: boolean;
}) {
  const { deals, err: dealsErr } = useDeals(workspaceId);
  const [waiting, setWaiting] = useState<WaitingRow[] | null>(null);
  const [due, setDue] = useState<CustomerRow[]>([]);
  /** New from the link page, nobody wrote to them yet. */
  const [fresh, setFresh] = useState<BoardRow[]>([]);
  const [counts, setCounts] = useState({ waiting: 0, due: 0, fresh: 0 });
  const [err, setErr] = useState<string | null>(null);
  /** What the people who wait wrote last, by chat. */
  const [said, setSaid] = useState<Record<string, string>>({});

  const [shops, setShops] = useState<CrmShop[]>([]);
  useEffect(() => {
    void createClient().rpc('crm_apps', { p_workspace: workspaceId }).then(({ data }) => setShops((data as CrmApps | null)?.shops ?? []));
  }, [workspaceId]);
  const [wa, setWa] = useState<WhatsappOverview | null>(null);
  useEffect(() => {
    if (whatsapp) void createClient().rpc('whatsapp_overview', { p_workspace: workspaceId }).then(({ data }) => setWa(data as WhatsappOverview | null));
  }, [whatsapp, workspaceId]);

  const seq = useRef(0);
  const load = useCallback(async () => {
    const run = ++seq.current;
    const sb = createClient();
    const tonight = new Date();
    tonight.setHours(23, 59, 59, 999);
    const [w, d, c, f] = await Promise.all([
      sb.rpc('inbox_conversations', { p_workspace: workspaceId, p_view: 'waiting' }).select('id,platform,participant_name,participant_avatar,last_in_at,waiting_since').neq('platform', X_INBOX ? '' : 'x'),
      sb.rpc('crm_people', { p_workspace: workspaceId, p_rules: { due: tonight.toISOString() }, p_sort: 'due', p_hide: X_INBOX ? null : 'x', p_limit: SHOWN }),
      sb.rpc('inbox_counts', { p_workspace: workspaceId }),
      sb.rpc('crm_people_board', { p_workspace: workspaceId, p_rules: { chat: 'link', stage: ['new'] }, p_hide: X_INBOX ? null : 'x', p_per: SHOWN }),
    ]);
    if (run !== seq.current) return;
    const failed = w.error ?? d.error ?? c.error ?? f.error;
    setErr(failed ? failed.message : null);
    const people = d.data as PeoplePage | null;
    const chats = (w.data ?? []) as unknown as WaitingRow[];
    setWaiting(chats);
    if (chats.length) {
      void sb.rpc('crm_last_lines', { p_conversations: chats.slice(0, 50).map((x) => x.id) }).then(({ data }) => {
        if (run === seq.current && data) setSaid(Object.fromEntries((data as { conversation_id: string; line: string | null; line_file: string | null }[]).map((l) => [l.conversation_id, saidText(l.line, l.line_file)])));
      });
    }
    setDue((people?.rows ?? []).map(toCustomer));
    const news = (f.data as PeopleBoard | null)?.stages.new;
    // Whoever has a chat is in the chats already.
    const rows = (news?.rows ?? []).filter((r) => r.link);
    setFresh(rows);
    setCounts({ fresh: (news?.total ?? 0) > SHOWN ? news?.total ?? 0 : rows.length, waiting: Number((c.data as { waiting?: number } | null)?.waiting ?? 0), due: people?.total ?? 0 });
  }, [workspaceId]);
  useEffect(() => {
    void load();
    const onFocus = () => void load();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [load]);
  usePostgresChanges({ table: 'conversations', filter: `workspace_id=eq.${workspaceId}`, onChange: () => void load() });
  usePostgresChanges({ table: 'customer_cards', filter: `workspace_id=eq.${workspaceId}`, onChange: () => void load() });

  const numbers = useMemo(() => dealNumbers(deals ?? [], settings.stages, new Date(), settings.currency), [deals, settings]);
  const todos = useMemo<Todo[]>(() => {
    const now = Date.now();
    const seen = new Set<string>();
    const out: Todo[] = [];
    const add = (id: string | null, t: Todo) => {
      if (id && seen.has(id)) return;
      if (id) seen.add(id);
      out.push(t);
    };
    // The database puts chats we can still answer first; the ones closing soon go on top of those.
    const chats = (waiting ?? []).map((c) => {
      const note = replyWindowNote(c, now);
      return { c, note, soon: !!note && !note.over };
    });
    const chat = ({ c, note, soon }: (typeof chats)[number]) =>
      add(c.id, { key: c.id, name: c.participant_name || 'Unknown', avatar: c.participant_avatar, platform: c.platform, text: said[c.id] || (note?.over ? 'No answer yet' : 'Needs a reply'), mark: note?.text ?? `Waiting ${when(c.waiting_since)}`, urgent: soon, href: chatHref(c.id), action: note?.over ? 'Open' : 'Reply' });
    const closes = (c: WaitingRow) => replyClosesAt(c.platform, c.last_in_at)?.getTime() ?? Infinity;
    chats.filter((x) => x.soon).sort((a, b) => closes(a.c) - closes(b.c)).forEach(chat);
    for (const p of due) {
      const late = !!p.follow_up_at && new Date(p.follow_up_at).getTime() <= now;
      add(p.conversation_id ?? p.card_id, { key: `${p.channel_id}:${p.customer_key}`, name: p.person_name || 'Unknown', avatar: p.person_avatar, platform: p.platform, text: 'You wanted to follow up', mark: p.follow_up_at ? followUpText(p.follow_up_at) : '', urgent: late, href: personHref(p), action: 'Open' });
    }
    chats.filter((x) => !x.soon && !x.note?.over).forEach(chat);
    for (const p of fresh) {
      if (p.link) add(p.card_id, { key: `link-${p.card_id}`, name: p.person_name || 'Unknown', avatar: p.person_avatar, platform: p.platform, text: linkText(p.link), mark: shortTime(p, when), urgent: false, href: personHref(p), action: 'Open' });
    }
    for (const d of unpaidOrders(deals ?? [], settings.stages, now)) {
      if (d.card_id) add(d.conversation_id ?? d.card_id, { key: `order-${d.id}`, name: d.person_name || 'Unknown', avatar: d.person_avatar, platform: d.platform ?? undefined, text: `Order ${d.order_ref}, ${money(d.amount ?? d.value, d.currency ?? settings.currency)} not paid yet`, mark: agoText(when(d.created_at)).replace(/^j/, 'J'), urgent: false, href: personHref(d), action: 'Open' });
    }
    for (const d of quietDeals(deals ?? [], settings.stages, now)) {
      // A walk-in has no chat to go to.
      if (d.card_id) add(d.conversation_id ?? d.card_id, { key: `sale-${d.id}`, name: d.person_name || 'Unknown', avatar: d.person_avatar, platform: d.platform ?? undefined, text: `${money(d.value, settings.currency)} not paid yet`, mark: `For ${daysIn(d.stage_at, now)}`, urgent: false, href: personHref(d), action: 'Open' });
    }
    chats.filter((x) => x.note?.over).forEach(chat);
    return out;
  }, [waiting, due, fresh, deals, settings, said]);

  const ready = waiting !== null && deals !== null;
  // The lists hold the first ones only; the counts hold them all.
  const total = Math.max(todos.length, counts.waiting + Math.max(0, counts.due - due.length) + counts.fresh);
  const problems = (wa?.numbers ?? []).flatMap((n) => {
    const p = problemOf(n);
    return p ? [{ id: n.id, name: n.name || n.phone, text: p.text }] : [];
  });

  return (
    <CrmFrame
      title="home"
      actions={
        <Link href="/crm/customers" className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full bg-card px-4 text-sm text-soft transition hover:text-ink">
          <span className="max-sm:sr-only">Sold this month</span><span className="sm:hidden" aria-hidden="true">This month</span>
          <b className="text-ink tabular-nums">{ready ? moneyWith(numbers.wonValue, settings.currency, numbers.other) : '...'}</b>
        </Link>
      }
    >
      {err || dealsErr ? <p className={`${errorBox} mb-3`} role="alert">{err ?? dealsErr}</p> : null}
      {problems.map((p) => (
        <Link key={p.id} href="/crm/whatsapp" className="mb-3 flex items-center gap-3 rounded-3xl bg-card px-4 py-3 text-sm transition hover:shadow-[0_2px_14px_rgba(28,26,20,0.1)]">
          <BrandIcon provider="whatsapp" className="h-6 w-6 shrink-0" />
          <span className="min-w-0 flex-1"><span className="block truncate font-bold">{p.name}</span><span className="text-[#9F2F2D] dark:text-[#f2a8a8]">{p.text}</span></span>
        </Link>
      ))}
      {shops.map((s) => {
        const p = shopProblem(s);
        return p ? (
          <Link key={s.id} href="/crm/apps" className="mb-3 flex items-center gap-3 rounded-3xl bg-card px-4 py-3 text-sm transition hover:shadow-[0_2px_14px_rgba(28,26,20,0.1)]">
            <ShopMark className="h-6 w-6" />
            <span className="min-w-0 flex-1"><span className="block truncate font-bold">{s.name}</span><span className="text-[#9F2F2D] dark:text-[#f2a8a8]">{p.text}</span></span>
          </Link>
        ) : null;
      })}
      {!ready ? (
        <div className="grid min-h-60 place-items-center rounded-3xl bg-card"><LoaderCircle className="h-5 w-5 animate-spin text-faint" aria-label="Loading" /></div>
      ) : todos.length === 0 ? (
        <div className="rounded-3xl bg-card px-6 py-12 text-center">
          <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-surface text-soft"><Check className="h-5 w-5" aria-hidden="true" /></span>
          <h2 className="mt-3 text-base font-bold">Nobody is waiting for you</h2>
          <p className="mx-auto mt-1 max-w-sm text-sm text-muted">When someone needs an answer, a follow-up or still has to pay, they show up here.</p>
        </div>
      ) : (
        <section className="overflow-hidden rounded-3xl bg-card">
          <h2 className="px-4 pt-4 pb-2 text-base font-bold">{total === 1 ? '1 person needs you now' : `${total.toLocaleString('en')} people need you now`}</h2>
          <ul className="divide-y divide-line-soft">
            {todos.slice(0, SHOWN).map((t) => {
              const mark = t.urgent ? 'font-bold text-[#9F2F2D] dark:text-[#f2a8a8]' : 'text-soft';
              return (
                <li key={t.key}>
                  <Link href={t.href} className="flex w-full items-center gap-3 px-4 py-3 text-left transition hover:bg-surface/60">
                    <Face name={t.name} avatar={t.avatar} platform={t.platform} size={40} tint={t.platform === 'whatsapp'} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-bold">{t.name}</span>
                      <span className="block truncate text-[13px] text-soft">{t.text}</span>
                      <span className={`block text-xs sm:hidden ${mark}`} suppressHydrationWarning>{t.mark}</span>
                    </span>
                    <span className={`shrink-0 text-xs max-sm:hidden ${mark}`} suppressHydrationWarning>{t.mark}</span>
                    <span className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-bold ${t.action === 'Reply' ? 'bg-ink text-paper' : 'bg-surface text-soft'}`}>{t.action}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
          {total > SHOWN ? <p className="border-t border-line-soft px-4 py-3 text-xs text-muted">And {(total - SHOWN).toLocaleString('en')} more in <Link href="/crm/chats?view=waiting" className="font-bold text-ink underline underline-offset-2">Chats</Link>{counts.fresh ? <> and <Link href="/crm/leads" className="font-bold text-ink underline underline-offset-2">Leads</Link></> : null}.</p> : null}
        </section>
      )}
    </CrmFrame>
  );
}

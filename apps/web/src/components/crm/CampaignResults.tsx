'use client';

/** How one campaign went (p376): how far it is, what came of it, and every person in it. */

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type ComponentType } from 'react';
import { ArrowLeft, Copy, Download, LoaderCircle, Pause, Play, Trash2 } from '@/components/icons';
import { errorBox, PillSelect, when } from '@/components/community/parts';
import CampaignFollowUps from '@/components/crm/CampaignFollowUps';
import CrmFrame from '@/components/crm/CrmFrame';
import TemplateBubble from '@/components/crm/TemplateBubble';
import TonePill from '@/components/crm/TonePill';
import { Part, Tile } from '@/components/crm/WhatsappStats';
import Pager from '@/components/ui/pager';
import {
  SHOWS, campaignState, followText, isLive, outLines, peopleCsv, personState, progress, share, showLabel, valuesAs, waitsText,
  type CampaignPerson, type CampaignResult, type Show,
} from '@/lib/campaigns';
import { money } from '@/lib/crm';
import { rulesText } from '@/lib/leads';
import { createClient } from '@/lib/supabase/client';
import { costText } from '@/lib/whatsapp';
import { filled, titleOf } from '@/lib/whatsappTemplates';

const card = 'min-w-0 rounded-3xl bg-card p-4 sm:p-5';
const PAGE = 50;
const num = (n: number) => n.toLocaleString('en');
const at = (iso: string) => new Date(iso).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' });
type Act = 'pause' | 'resume' | 'cancel' | 'copy' | 'delete';

export default function CampaignResults({ initial }: { initial: CampaignResult }) {
  const router = useRouter();
  const [c, setC] = useState(initial);
  const [busy, setBusy] = useState<Act | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [beat, setBeat] = useState(0);

  const load = useCallback(async () => {
    const { data } = await createClient().rpc('whatsapp_campaign_get', { p_campaign: initial.id });
    if (!data) return;
    setC(data as CampaignResult);
    setBeat((b) => b + 1);
  }, [initial.id]);
  // Marks for delivered, opened and replied keep coming after the last one is out.
  const quick = c.status === 'sending';
  useEffect(() => {
    if (c.status === 'cancelled') return;
    const t = window.setInterval(() => { if (!document.hidden) void load(); }, quick ? 10_000 : 30_000);
    return () => window.clearInterval(t);
  }, [quick, c.status, load]);

  const act = async (what: Act) => {
    if (busy) return;
    if (what === 'cancel' && !window.confirm(`Cancel "${c.name}"? ${num(c.numbers.waiting)} people who are still waiting will not get it.${c.followUps?.some((f) => f.status !== 'done' && f.status !== 'cancelled') ? ' Its follow-ups are cancelled too.' : ''} This cannot be undone.`)) return;
    if (what === 'delete' && !window.confirm(`Delete "${c.name}" and its results? The messages stay in the chats. This cannot be undone.`)) return;
    setBusy(what);
    setErr(null);
    const { data, error } = await createClient().rpc('whatsapp_campaign_do', { p_campaign: c.id, p_what: what });
    if (!error && what === 'copy') return router.push(`/crm/whatsapp/campaigns?number=${c.channelId}&draft=${data as string}`);
    if (!error && what === 'delete') return router.push(c.parentId ? `/crm/whatsapp/campaigns/${c.parentId}` : `/crm/whatsapp/campaigns?number=${c.channelId}`);
    setBusy(null);
    if (error) setErr(error.message);
    await load();
  };

  const n = c.numbers;
  const s = campaignState(c.status);
  const p = progress(n);
  const all = p.all;
  const waits = c.status === 'sending' ? waitsText(c, c.limit) : null;
  const spent = c.spent ? costText(Number(c.spent.cost), c.spent.currency) : null;
  const guess = c.cost !== null && c.currency ? costText(Number(c.cost), c.currency) : null;
  const icon = (a: Act, I: ComponentType<{ className?: string }>) => (busy === a ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : <I className="h-4 w-4" aria-hidden="true" />);

  return (
    <CrmFrame title="campaigns">
      <div className="[--s-out:#2a78d6] dark:[--s-out:#3987e5]">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Link href={c.parentId ? `/crm/whatsapp/campaigns/${c.parentId}` : `/crm/whatsapp/campaigns?number=${c.channelId}`} className="inline-flex h-9 min-w-0 max-w-full items-center gap-1.5 rounded-full bg-card px-3.5 text-xs font-bold text-soft transition hover:text-ink"><ArrowLeft className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /><span className="truncate">{c.parentId ? c.parentName : 'All campaigns'}</span></Link>
          <span className="min-w-0 truncate text-xs text-muted">{c.number}</span>
        </div>
        {err ? <p className={`${errorBox} mb-3`} role="alert">{err}</p> : null}

        <section className={card}>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <div className="min-w-0 flex-1 basis-56">
              <div className="flex flex-wrap items-center gap-2"><h2 className="min-w-0 break-words font-display text-xl font-extrabold tracking-tight">{c.name}</h2><TonePill tone={s.tone}>{s.label}</TonePill></div>
              <p className="mt-0.5 text-xs text-muted" suppressHydrationWarning>
                {c.status === 'scheduled' && c.startAt ? `Goes out ${at(c.startAt)}` : c.startedAt ? `Started ${at(c.startedAt)}` : 'Not started'}{c.by ? ` by ${c.by}` : ''}. {c.parentId ? `${followText(c)}. ${isLive(c.status) || c.status === 'paused' ? `Up to ${num(c.people ?? 0)} people` : `${num(all)} ${all === 1 ? 'person' : 'people'}`}` : `${num(all)} ${all === 1 ? 'person' : 'people'}`}.
              </p>
            </div>
            {c.canManage ? (
              <div className="flex flex-wrap items-center gap-2">
                {c.status === 'sending' || c.status === 'scheduled' ? <button type="button" disabled={!!busy} onClick={() => void act('pause')} className="btn btn-primary btn-sm">{icon('pause', Pause)}Pause</button> : null}
                {c.status === 'paused' ? <button type="button" disabled={!!busy} onClick={() => void act('resume')} className="btn btn-primary btn-sm">{icon('resume', Play)}Go on</button> : null}
                {['sending', 'scheduled', 'paused'].includes(c.status) ? <button type="button" disabled={!!busy} onClick={() => void act('cancel')} className="btn btn-ghost btn-sm !text-[#9F2F2D] dark:!text-[#f2a8a8]">Cancel it</button> : null}
                {c.parentId ? null : <button type="button" disabled={!!busy} onClick={() => void act('copy')} className="btn btn-ghost btn-sm">{icon('copy', Copy)}Make a copy</button>}
                {c.status === 'done' || c.status === 'cancelled' ? <button type="button" disabled={!!busy} onClick={() => void act('delete')} aria-label="Delete campaign" title="Delete campaign" className="grid h-9 w-9 place-items-center rounded-full text-soft transition hover:bg-surface hover:text-ink">{icon('delete', Trash2)}</button> : null}
              </div>
            ) : null}
          </div>
          {c.status === 'paused' ? <p className={`${errorBox} mt-3`}>{c.why ?? 'You paused it. Nobody else gets it until you go on.'}</p> : null}
          {waits ? <p className="mt-3 rounded-2xl bg-surface px-4 py-3 text-xs text-soft">{waits}</p> : null}
          {n.waiting > 0 && c.status !== 'scheduled' ? (
            <div className="mt-4">
              <div className="flex justify-between text-xs text-muted"><span>{num(p.done)} of {num(all)} done</span><span>{share(p.done, all)}</span></div>
              <div className="mt-1 h-2 overflow-hidden rounded-full bg-ink/10" role="progressbar" aria-label="How far it is" aria-valuemin={0} aria-valuemax={all} aria-valuenow={p.done}><span className="block h-full rounded-full bg-[#25D366] transition-[width]" style={{ width: `${all ? (p.done / all) * 100 : 0}%` }} /></div>
            </div>
          ) : null}
        </section>

        <dl className="mt-4 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
          <Tile label="Delivered" value={share(n.delivered, n.sent)} note={`${num(n.delivered)} of ${num(n.sent)} sent`} />
          <Tile label="Opened" value={share(n.read, n.sent)} note={`${num(n.read)} people, or a few more`} />
          <Tile label="Replied" value={share(n.replied, n.sent)} note={`${num(n.replied)} ${n.replied === 1 ? 'person' : 'people'}`} />
          <Tile label="Meta cost" value={spent ?? guess ?? 'None yet'} note={spent ? `Estimated for ${num(c.spent!.messages)} delivered` : c.parentId ? 'At most' : 'Estimate for everyone'} />
        </dl>

        {c.parentId ? null : <CampaignFollowUps c={c} onChanged={load} />}

        <div className="mt-4 grid items-start gap-4 lg:grid-cols-2">
          <section className={card}>
            <h2 className="text-base font-bold">What people did</h2>
            <ul className="mt-3 space-y-3">
              <Part label="Delivered" n={n.delivered} of={n.sent} fill="var(--s-out)" />
              <Part label="Opened" n={n.read} of={n.sent} fill="var(--s-out)" />
              <Part label="Replied" n={n.replied} of={n.sent} fill="var(--s-out)" />
              <Part label="Pressed a reply button" n={n.pressed} of={n.sent} fill="var(--s-out)" />
              <Part label="Said stop" n={n.stopped} of={n.sent} fill="#d9534f" />
            </ul>
            <p className="mt-3 text-xs text-muted">Of the {num(n.sent)} messages sent. Some people hide when they open a message, so the real number is a bit higher. Meta does not tell who pressed a link.</p>
          </section>
          <div className="grid gap-4">
            <section className={card}>
              <h2 className="text-base font-bold">Sales after it</h2>
              {c.won.deals ? <p className="mt-1 text-sm text-soft"><b className="text-ink">{num(c.won.deals)} {c.won.deals === 1 ? 'sale' : 'sales'}{c.won.currency ? `, ${money(Number(c.won.value), c.won.currency)}` : ''}</b> won within 30 days after the message.</p>
                : <p className="mt-1 text-sm text-muted">No sale yet. When someone who got this message buys, add the sale to their card and it counts here.</p>}
            </section>
            {c.reasons.length || outLines(c.out, c.template?.category ?? 'marketing', c.restDays).length ? (
              <section className={card}>
                <h2 className="text-base font-bold">Who did not get it</h2>
                <ul className="mt-2 space-y-1.5 text-sm text-soft">
                  {c.reasons.map((r, i) => <li key={i} className="flex gap-3"><span className="w-10 shrink-0 text-right font-bold tabular-nums text-ink">{num(r.people)}</span><span className="min-w-0 break-words">{r.reason ?? 'WhatsApp did not deliver it.'}</span></li>)}
                </ul>
                {outLines(c.out, c.template?.category ?? 'marketing', c.restDays).length ? <p className="mt-3 text-xs text-muted">Left out before the start: {outLines(c.out, c.template?.category ?? 'marketing', c.restDays).join('; ')}.</p> : null}
              </section>
            ) : null}
            {c.template ? (
              <section className={card}>
                <h2 className="text-base font-bold">{titleOf(c.template.name)}</h2>
                <p className="mt-0.5 text-xs text-muted">To: {c.parentId ? `${followText(c)}, from ${c.parentName}` : rulesText(c.audience, () => c.number ?? undefined)}</p>
                <div className="mt-3 rounded-2xl bg-paper px-4 py-4"><div className="ml-auto w-fit max-w-full"><TemplateBubble small view={filled(c.template, valuesAs(c.values, 'Aina'))} fileName={c.template.file?.name} /></div></div>
              </section>
            ) : null}
          </div>
        </div>

        <People c={c} beat={beat} />
      </div>
    </CrmFrame>
  );
}

function People({ c, beat }: { c: CampaignResult; beat: number }) {
  const [show, setShow] = useState<Show>('all');
  const [page, setPage] = useState(1);
  const [got, setGot] = useState<{ total: number; rows: CampaignPerson[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const turn = useRef(0);
  useEffect(() => {
    const mine = ++turn.current;
    void createClient().rpc('whatsapp_campaign_people_list', { p_campaign: c.id, p_show: show, p_limit: PAGE, p_offset: (page - 1) * PAGE }).then(({ data, error }) => {
      if (mine !== turn.current) return;
      setErr(error ? 'Could not load the people. Try again.' : null);
      if (!error) setGot(data as { total: number; rows: CampaignPerson[] });
    });
  }, [c.id, show, page, beat]);

  const save = async () => {
    setSaving(true);
    setErr(null);
    const rows: CampaignPerson[] = [];
    for (;;) {
      const { data, error } = await createClient().rpc('whatsapp_campaign_people_list', { p_campaign: c.id, p_show: show, p_limit: 1000, p_offset: rows.length });
      if (error) {
        setSaving(false);
        return setErr('Could not make the file. Try again.');
      }
      const more = data as { total: number; rows: CampaignPerson[] };
      rows.push(...more.rows);
      if (!more.rows.length || rows.length >= more.total) break;
    }
    const url = URL.createObjectURL(new Blob([`\uFEFF${peopleCsv(rows)}`], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${c.name.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'campaign'}-${show}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    setSaving(false);
  };

  const all = progress(c.numbers).all;
  return (
    <section className={`${card} mt-4`}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="min-w-0 flex-1 text-base font-bold">People</h2>
        <PillSelect label="Which people" value={show} active={show !== 'all'} onChange={(v) => { setShow(v); setPage(1); setGot(null); }} options={SHOWS.map((v) => ({ value: v, label: showLabel(v, c.numbers, all) }))} />
        <button type="button" onClick={() => void save()} disabled={saving || !got?.total} className="btn btn-ghost btn-sm">{saving ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Download className="h-3.5 w-3.5" aria-hidden="true" />}Save as file</button>
      </div>
      {err ? <p className={`${errorBox} mt-3`} role="alert">{err}</p> : null}
      {!got && !err ? <LoaderCircle className="mx-auto my-8 h-5 w-5 animate-spin text-faint" aria-label="Loading" /> : null}
      {got && !got.rows.length ? <p className="py-8 text-center text-sm text-muted">Nobody here.</p> : null}
      {got?.rows.length ? (
        <ul className="mt-2 divide-y divide-line-soft">
          {got.rows.map((p) => {
            const s = personState(p);
            const inside = (
              <>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-bold">{p.name || (p.phone ? `+${p.phone}` : 'WhatsApp user')}</span>
                  <span className="block text-xs text-muted">{p.reason ?? (p.name && p.phone ? `+${p.phone}` : '')}</span>
                </span>
                <span className="flex shrink-0 items-center gap-2"><TonePill tone={s.tone}>{s.label}</TonePill><span className="w-10 text-right text-xs text-muted" suppressHydrationWarning>{when(s.at)}</span></span>
              </>
            );
            const look = 'flex items-center gap-3 px-1 py-2.5';
            return (
              <li key={p.id}>
                {p.conversationId ? <Link href={`/crm/chats?chat=${p.conversationId}`} className={`${look} rounded-2xl transition hover:bg-surface`}>{inside}</Link> : <div className={look}>{inside}</div>}
              </li>
            );
          })}
        </ul>
      ) : null}
      {got ? <Pager className="mt-3" page={page} pageSize={PAGE} total={got.total} onPage={setPage} /> : null}
    </section>
  );
}

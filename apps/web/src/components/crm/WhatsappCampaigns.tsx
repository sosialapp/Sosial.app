'use client';

/** WhatsApp campaigns (p376): the list with how each one went, and the form for a new one. */

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, ChevronRight, Plus } from '@/components/icons';
import { errorBox } from '@/components/community/parts';
import CampaignFormView from '@/components/crm/CampaignForm';
import CrmFrame from '@/components/crm/CrmFrame';
import TonePill from '@/components/crm/TonePill';
import { campaignState, isLive, progress, share, waitsText, type Campaign, type CampaignsData } from '@/lib/campaigns';
import { createClient } from '@/lib/supabase/client';

export default function WhatsappCampaigns({ initial, draft, numbers }: { initial: CampaignsData; draft?: string; numbers: { id: string; label: string }[] }) {
  const router = useRouter();
  const [data, setData] = useState(initial);
  const can = data.canManage;
  const [edit, setEdit] = useState<Campaign | 'new' | null>(() => (can && initial.campaigns.find((c) => c.id === draft && c.status === 'draft')) || null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data: d, error } = await createClient().rpc('whatsapp_campaigns_get', { p_channel: initial.id });
    if (error) setErr(error.message);
    else {
      setErr(null);
      setData(d as CampaignsData);
    }
  }, [initial.id]);
  const live = !edit && data.campaigns.some((c) => isLive(c.status) || c.followUps?.some((f) => isLive(f.status)));
  useEffect(() => {
    if (!live) return;
    const t = window.setInterval(() => { if (!document.hidden) void load(); }, 15_000);
    return () => window.clearInterval(t);
  }, [live, load]);

  if (edit) {
    return (
      <CampaignFormView
        data={data}
        from={edit === 'new' ? null : edit}
        onClose={async () => {
          await load();
          setEdit(null);
          window.history.replaceState(null, '', `/crm/whatsapp/campaigns?number=${data.id}`);
        }}
        onStarted={(id) => router.push(`/crm/whatsapp/campaigns/${id}`)}
      />
    );
  }

  const start = data.status === 'connected' && can;
  return (
    <CrmFrame
      title="campaigns"
      actions={start ? (
        <button type="button" onClick={() => setEdit('new')} aria-label="New campaign" className="btn btn-bolt h-10 shrink-0 max-sm:w-10 max-sm:!px-0">
          <Plus className="h-4 w-4" aria-hidden="true" /><span className="max-sm:hidden">New campaign</span>
        </button>
      ) : null}
    >
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Link href="/crm/whatsapp" className="inline-flex h-9 items-center gap-1.5 rounded-full bg-card px-3.5 text-xs font-bold text-soft transition hover:text-ink"><ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />WhatsApp</Link>
        {numbers.length > 1 ? (
          <select value={data.id} aria-label="Number" onChange={(e) => router.push(`/crm/whatsapp/campaigns?number=${e.target.value}`)} className="field h-9 !w-auto max-w-full !py-0 text-base lg:text-sm">
            {numbers.map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}
          </select>
        ) : <span className="min-w-0 truncate text-xs text-muted">{data.name || data.phone}</span>}
        <span className="text-xs text-muted sm:ml-auto">{data.limit === null ? '' : `Meta lets you write to ${data.limit.toLocaleString('en')} people a day. Used: ${data.used.toLocaleString('en')}.`}</span>
      </div>
      {err ? <p className={`${errorBox} mb-3`} role="alert">{err}</p> : null}
      {data.status !== 'connected' ? <p className={`${errorBox} mb-3`}>This number is not connected, so campaigns cannot go out. <Link href="/crm/whatsapp" className="font-bold underline">Connect it again</Link></p> : null}

      {data.campaigns.length === 0 ? (
        <section className="rounded-3xl bg-card p-5 sm:p-7">
          <h2 className="font-display text-xl font-extrabold tracking-tight">One message to many customers</h2>
          <p className="mt-1.5 max-w-xl text-sm text-soft">Pick a group and a template. You see who gets it and what Meta charges before anything goes out, and afterwards who opened it, who replied and what they bought.</p>
          {data.templates.length === 0 ? (
            <p className="mt-4 max-w-xl text-sm text-soft">
              {data.waiting ? 'Meta is still checking your template. Come back when it is approved.' : 'A campaign needs a template that Meta approved.'}{' '}
              {can ? <Link href={`/crm/whatsapp/templates?number=${data.id}`} className="font-bold text-ink underline underline-offset-2">{data.waiting ? 'See templates' : 'Write one first'}</Link> : null}
            </p>
          ) : null}
          {start ? <button type="button" onClick={() => setEdit('new')} className="btn btn-primary mt-5"><Plus className="h-4 w-4" aria-hidden="true" />New campaign</button> : can ? null : <p className="mt-4 text-sm text-muted">Ask an owner or admin of your team to make one.</p>}
        </section>
      ) : (
        <ul className="overflow-hidden rounded-3xl bg-card">
          {data.campaigns.map((c) => {
            const row = <Row c={c} limit={data.limit} />;
            const look = 'flex w-full items-center gap-3 px-4 py-3.5 text-left transition hover:bg-surface sm:px-5';
            return (
              <li key={c.id} className="border-b border-line-soft last:border-0">
                {c.status !== 'draft' ? <Link href={`/crm/whatsapp/campaigns/${c.id}`} className={look}>{row}</Link>
                  : can ? <button type="button" onClick={() => setEdit(c)} className={look}>{row}</button>
                    : <div className="flex items-center gap-3 px-4 py-3.5 sm:px-5">{row}</div>}
              </li>
            );
          })}
        </ul>
      )}
    </CrmFrame>
  );
}

const day = (iso: string) => new Date(iso).toLocaleString('en', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

function Row({ c, limit }: { c: Campaign; limit: number | null }) {
  const s = campaignState(c.status);
  const p = progress(c.numbers);
  const n = c.numbers;
  const follow = c.followUps?.filter((f) => f.status !== 'cancelled').length ?? 0;
  const line = c.status === 'draft' ? 'Not sent yet'
    : c.status === 'scheduled' && c.startAt ? `Goes out ${day(c.startAt)} to ${(c.people ?? 0).toLocaleString('en')} people`
      : c.status === 'paused' && c.why ? c.why
        : c.status === 'sending' ? waitsText(c, limit) ?? `${p.done.toLocaleString('en')} of ${p.all.toLocaleString('en')} done`
          : `${(c.people ?? 0).toLocaleString('en')} people${c.startedAt ? `, ${day(c.startedAt)}` : ''}`;
  return (
    <>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 truncate text-sm font-bold">{c.name || 'No name yet'}</span>
          <TonePill tone={s.tone}>{s.label}</TonePill>
        </span>
        <span className="mt-0.5 block text-xs text-muted" suppressHydrationWarning>{line}{follow ? ` · ${follow} ${follow === 1 ? 'follow-up' : 'follow-ups'}` : ''}</span>
        {n.sent ? <span className="mt-1 block text-xs text-soft sm:hidden">{share(n.delivered, n.sent)} delivered, {share(n.read, n.sent)} opened, {share(n.replied, n.sent)} replied</span> : null}
      </span>
      {n.sent ? (
        <span className="flex shrink-0 gap-5 text-right text-xs text-muted max-sm:hidden">
          {([['Delivered', n.delivered], ['Opened', n.read], ['Replied', n.replied]] as const).map(([label, x]) => (
            <span key={label} className="w-14"><span className="block text-sm font-bold tabular-nums text-ink">{share(x, n.sent)}</span>{label}</span>
          ))}
        </span>
      ) : null}
      <ChevronRight className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
    </>
  );
}

'use client';

/** The WhatsApp page (p364): each number, what is left to set up, and what it costs. */

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { BarChart3, Bot, Check, ChevronRight, ExternalLink, FileText, Info, LoaderCircle, Megaphone, MessageCircle, Plus, RefreshCw, TriangleAlert } from '@/components/icons';
import { BrandIcon } from '@/components/BrandIcon';
import DisconnectChannel from '@/components/DisconnectChannel';
import { errorBox } from '@/components/community/parts';
import CrmFrame from '@/components/crm/CrmFrame';
import WhatsappConnect from '@/components/crm/WhatsappConnect';
import { edgeErrorMessage } from '@/lib/functions';
import { createClient } from '@/lib/supabase/client';
import { FREE_REPLIES, canAskHistory, costText, freeText, historyText, problemOf, setupSteps, type WhatsappNumber, type WhatsappOverview } from '@/lib/whatsapp';

const POINTS = [
  'Customers keep writing to your normal number.',
  'You and your team answer them here, with sales and notes beside the chat.',
  'Your phone keeps working. What you type on it shows here too.',
];

export default function Whatsapp({ workspaceId, canConnect, initial }: { workspaceId: string; canConnect: boolean; initial: WhatsappOverview }) {
  const [data, setData] = useState(initial);
  const [err, setErr] = useState<string | null>(null);
  /** Connecting: a new number, or this one again. */
  const [connect, setConnect] = useState<'new' | WhatsappNumber | null>(null);

  // From the Channels page (?connect=new, or a number's id): open the box once.
  useEffect(() => {
    const url = new URL(window.location.href);
    const want = url.searchParams.get('connect');
    if (!want) return;
    url.searchParams.delete('connect');
    window.history.replaceState(window.history.state, '', url);
    if (!canConnect) return;
    if (want === 'new') {
      if (initial.limit === null || initial.used < initial.limit) setConnect('new');
    } else setConnect(initial.numbers.find((n) => n.id === want) ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const load = useCallback(async () => {
    const { data: d, error } = await createClient().rpc('whatsapp_overview', { p_workspace: workspaceId });
    if (error) return setErr(error.message);
    setErr(null);
    setData(d as WhatsappOverview);
  }, [workspaceId]);
  // Set-up steps happen in other tabs and on phones: look again now and then.
  useEffect(() => {
    const seen = () => document.visibilityState === 'visible' && void load();
    const t = window.setInterval(seen, 20_000);
    window.addEventListener('focus', seen);
    return () => {
      window.clearInterval(t);
      window.removeEventListener('focus', seen);
    };
  }, [load]);
  // Disconnected from the menu on a card: that refreshes the page's own data.
  useEffect(() => setData(initial), [initial]);

  const full = data.limit !== null && data.used >= data.limit;
  const add = canConnect && data.numbers.length > 0 ? (
    <button type="button" onClick={() => setConnect('new')} disabled={full} title={full ? `Your plan includes ${data.limit} ${data.limit === 1 ? 'number' : 'numbers'}` : undefined} aria-label="Connect a number" className="btn btn-bolt h-10 shrink-0 max-sm:w-10 max-sm:!px-0">
      <Plus className="h-4 w-4" aria-hidden="true" /><span className="max-sm:hidden">Connect a number</span>
    </button>
  ) : null;

  return (
    <CrmFrame title="whatsapp" actions={add}>
      {err ? <p className={`${errorBox} mb-3`} role="alert">{err}</p> : null}
      {data.numbers.length === 0 ? (
        <section className="rounded-3xl bg-card px-5 py-9 text-center sm:px-8">
          <span className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-surface"><BrandIcon provider="whatsapp" className="h-14 w-14" /></span>
          <h2 className="mt-4 font-display text-xl font-extrabold tracking-tight">Answer WhatsApp in Sosial</h2>
          <ul className="mx-auto mt-4 max-w-md space-y-2 text-left text-sm text-soft">
            {POINTS.map((p) => <li key={p} className="flex gap-2.5"><Check className="mt-0.5 h-4 w-4 shrink-0 text-[#1f9d55]" aria-hidden="true" />{p}</li>)}
          </ul>
          {canConnect
            ? <button type="button" onClick={() => setConnect('new')} className="btn btn-bolt mt-6">Connect a number</button>
            : <p className="mt-6 text-sm text-muted">Ask an owner or admin of your team to connect a number.</p>}
        </section>
      ) : (
        <ul className="grid items-start gap-4 xl:grid-cols-2">
          {data.numbers.map((n) => <NumberCard key={n.id} n={n} workspaceId={workspaceId} canConnect={canConnect} onConnect={() => setConnect(n)} onChecked={load} />)}
        </ul>
      )}
      {data.limit !== null && data.numbers.length > 0 ? <p className="mt-4 text-xs text-muted">{data.used} of {data.limit} {data.limit === 1 ? 'number' : 'numbers'} on your plan in use.</p> : null}
      {connect ? (
        <WhatsappConnect
          workspaceId={workspaceId}
          again={connect === 'new' ? null : connect}
          onClose={() => setConnect(null)}
          onDone={load}
        />
      ) : null}
    </CrmFrame>
  );
}

function NumberCard({ n, workspaceId, canConnect, onConnect, onChecked }: {
  n: WhatsappNumber;
  workspaceId: string;
  canConnect: boolean;
  onConnect: () => void;
  onChecked: () => Promise<void>;
}) {
  const [checking, setChecking] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  /** What Meta said when we asked for the older chats. */
  const [answer, setAnswer] = useState<string | null>(null);
  const steps = setupSteps(n);
  const problem = problemOf(n);
  const history = historyText(n);
  const share = Math.min(100, (n.freeUsed / FREE_REPLIES) * 100);
  const label = n.name || n.phone || 'WhatsApp';

  const check = async () => {
    setChecking(true);
    setErr(null);
    const { data, error } = await createClient().functions.invoke('whatsapp-connect', { body: { action: 'check', workspace_id: workspaceId, channel_id: n.id } });
    const res = data as { ok?: boolean; error?: string } | null;
    if (error || !res?.ok) setErr(res?.error ?? 'Could not check right now. Try again.');
    else {
      await new Promise((r) => setTimeout(r, 5000));
      await onChecked();
    }
    setChecking(false);
  };

  const askChats = async () => {
    setAsking(true);
    setAnswer(null);
    const { data, error } = await createClient().functions.invoke('whatsapp-connect', { body: { action: 'history', workspace_id: workspaceId, channel_id: n.id } });
    const res = data as { ok?: boolean; error?: string } | null;
    if (error || !res?.ok) setAnswer(res?.error ?? (error ? await edgeErrorMessage(error) : null) ?? 'Could not ask right now. Try again.');
    await onChecked();
    setAsking(false);
  };

  return (
    <li className="min-w-0 rounded-3xl bg-card p-4 sm:p-5">
      <div className="flex items-center gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-surface"><BrandIcon provider="whatsapp" className="h-11 w-11" /></span>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-base font-bold">{label}</h2>
          <p className="truncate text-xs text-muted">{n.phone}</p>
        </div>
        <Link href="/crm/chats" aria-label={`Open chats: ${label}`} title="Open chats" className="icon-btn"><MessageCircle className="h-4 w-4" aria-hidden="true" /></Link>
        {canConnect ? <DisconnectChannel workspaceId={workspaceId} provider="whatsapp" externalId={n.phoneId} label={label} compact /> : null}
      </div>

      {problem ? (
        <div role="alert" className={`${errorBox} mt-4 flex flex-wrap items-center gap-3`}>
          <TriangleAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 basis-52">{problem.text}</span>
          {problem.reconnect && canConnect ? <button type="button" onClick={onConnect} className="btn btn-primary !px-4 !py-2 !text-xs">Connect again</button> : null}
        </div>
      ) : null}

      <div className="mt-4 rounded-2xl bg-surface p-4">
        <p className="text-sm font-bold tabular-nums">{freeText(n)}</p>
        <div className="mt-2 h-2 overflow-hidden rounded-full bg-ink/10" role="progressbar" aria-label="Free replies used this month" aria-valuemin={0} aria-valuemax={FREE_REPLIES} aria-valuenow={Math.min(n.freeUsed, FREE_REPLIES)}>
          <span className={`block h-full rounded-full ${share >= 100 ? 'bg-[#d9534f]' : share >= 80 ? 'bg-[#f0a24e]' : 'bg-[#25D366]'}`} style={{ width: `${share}%` }} />
        </div>
        <p className="mt-3 text-sm text-soft">Estimated Meta cost this month: <span className="font-bold text-ink tabular-nums">{costText(n.cost, n.currency)}</span></p>
        <p className="mt-1 text-xs text-muted">Meta charges your card for replies after the free ones. Sosial adds nothing on top.</p>
      </div>

      <Link href={`/crm/whatsapp/replies?number=${n.id}`} className="mt-3 flex items-center gap-3 rounded-2xl bg-surface p-4 transition hover:brightness-[0.98] dark:hover:brightness-110">
        <Bot className={`h-5 w-5 shrink-0 ${n.auto ? 'text-[var(--wa-green)]' : 'text-muted'}`} aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-bold">Automatic replies</span>
          <span className="block text-xs text-muted">{n.auto ? 'On. Welcome, away, words and buttons.' : 'Off. Greet customers and answer common questions for you.'}</span>
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
      </Link>

      <Link href={`/crm/whatsapp/campaigns?number=${n.id}`} className="mt-3 flex items-center gap-3 rounded-2xl bg-surface p-4 transition hover:brightness-[0.98] dark:hover:brightness-110">
        <Megaphone className="h-5 w-5 shrink-0 text-[var(--wa-green)]" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-bold">Campaigns</span>
          <span className="block text-xs text-muted">One message to many customers. See who read it and who replied.</span>
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
      </Link>

      <Link href={`/crm/whatsapp/templates?number=${n.id}`} className="mt-3 flex items-center gap-3 rounded-2xl bg-surface p-4 transition hover:brightness-[0.98] dark:hover:brightness-110">
        <FileText className="h-5 w-5 shrink-0 text-[var(--wa-green)]" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-bold">Templates</span>
          <span className="block text-xs text-muted">Messages Meta approved. They can go out after 24 hours too.</span>
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
      </Link>

      <Link href={`/crm/whatsapp/stats?number=${n.id}`} className="mt-3 flex items-center gap-3 rounded-2xl bg-surface p-4 transition hover:brightness-[0.98] dark:hover:brightness-110">
        <BarChart3 className="h-5 w-5 shrink-0 text-[var(--wa-green)]" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-bold">Stats</span>
          <span className="block text-xs text-muted">Messages, new chats, reply time and busy hours.</span>
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
      </Link>

      <ul className="mt-4 divide-y divide-line-soft">
        {steps.map((s) => (
          <li key={s.key} className="flex items-center gap-3 py-2.5">
            <span className={`grid h-6 w-6 shrink-0 place-items-center rounded-full ${s.done ? 'bg-[#25D366] text-[#0b1220]' : 'border border-line text-transparent'}`}>
              <Check className="h-3.5 w-3.5" aria-hidden="true" /><span className="sr-only">{s.done ? 'Done' : 'To do'}</span>
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-bold">{s.label}</span>
              <span className="block text-xs text-muted">{s.note}</span>
            </span>
            {!s.done && s.href ? (
              <a href={s.href} target="_blank" rel="noreferrer" className="inline-flex shrink-0 items-center gap-1 rounded-full bg-surface px-3 py-1.5 text-xs font-bold text-soft transition hover:text-ink">{s.action}<ExternalLink className="h-3 w-3" aria-hidden="true" /></a>
            ) : null}
          </li>
        ))}
      </ul>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {n.status !== 'connected' ? null : <button type="button" onClick={() => void check()} disabled={checking} className="btn btn-ghost !px-4 !py-2 !text-xs">
          {checking ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
          {checking ? 'Checking' : 'Check again'}
        </button>}
        {err ? <span className="text-xs text-[#9F2F2D] dark:text-[#f2a8a8]" role="alert">{err}</span> : null}
      </div>
      {canConnect && canAskHistory(n) ? (
        <div className="mt-3 rounded-2xl bg-surface p-4">
          <div className="flex flex-wrap items-center gap-3">
            <span className="min-w-0 flex-1 basis-52">
              <span className="block text-sm font-bold">Older chats</span>
              <span className="block text-xs text-muted">{history} Meta shares them only in the first 24 hours after you add the number.</span>
            </span>
            <button type="button" onClick={() => void askChats()} disabled={asking} className="btn btn-primary !px-4 !py-2 !text-xs">
              {asking ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}{asking ? 'Asking Meta' : 'Ask Meta again'}
            </button>
          </div>
          {answer ? <p className={`${errorBox} mt-3 break-words`} role="alert">{answer}</p> : null}
        </div>
      ) : null}
      {history || n.onPhone ? (
        <div className="mt-3 space-y-1.5 text-xs text-muted">
          {history && !(canConnect && canAskHistory(n)) ? <p className="flex gap-2"><Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />{history}</p> : null}
          {n.onPhone ? <p className="flex gap-2"><Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />Open the WhatsApp Business app on your phone at least once every two weeks, or WhatsApp disconnects it.</p> : null}
        </div>
      ) : null}
    </li>
  );
}

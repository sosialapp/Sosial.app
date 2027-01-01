'use client';

/** Under the results of a campaign (p377): its follow-ups, and a new one for the people who are left. */

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronRight, LoaderCircle, Plus, Send } from '@/components/icons';
import { errorBox } from '@/components/community/parts';
import { FollowFields } from '@/components/crm/CampaignMessage';
import CrmDialog from '@/components/crm/CrmDialog';
import TonePill from '@/components/crm/TonePill';
import {
  campaignState, followDraft, followOf, followText, MAX_FOLLOW, newFollow, outLines, share, valuesProblem, waitsText,
  type Campaign, type CampaignLook, type CampaignResult, type FollowForm,
} from '@/lib/campaigns';
import { createClient } from '@/lib/supabase/client';
import { costText } from '@/lib/whatsapp';
import { cannotSend } from '@/lib/whatsappTemplates';

const num = (n: number) => n.toLocaleString('en');
const day = (iso: string) => new Date(iso).toLocaleString('en', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

export default function CampaignFollowUps({ c, onChanged }: { c: CampaignResult; onChanged: () => Promise<void> }) {
  const all = c.followUps ?? [];
  const alive = all.filter((f) => f.status !== 'cancelled');
  const [edit, setEdit] = useState<FollowForm | null>(null);
  const can = c.canManage && ['scheduled', 'sending', 'paused', 'done'].includes(c.status);
  if (!all.length && !can) return null;
  return (
    <section className="mt-4 min-w-0 rounded-3xl bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-56">
          <h2 className="text-base font-bold">Follow-ups</h2>
          <p className="mt-0.5 text-xs text-muted">Another message for people who did not open or answer the first one. It stops for everyone who replies, buys or says stop.</p>
        </div>
        {can && alive.length < MAX_FOLLOW ? <button type="button" onClick={() => setEdit(newFollow(alive.map((f) => f.days ?? 0)))} className="btn btn-primary btn-sm"><Plus className="h-4 w-4" aria-hidden="true" />Add a follow-up</button> : null}
      </div>
      {all.length ? (
        <ul className="mt-3 divide-y divide-line-soft">
          {all.map((f) => {
            const inside = <Row f={f} limit={c.limit} />;
            const look = '-mx-2 flex w-[calc(100%+1rem)] items-center gap-3 rounded-2xl px-2 py-3 text-left transition hover:bg-surface';
            return (
              <li key={f.id}>
                {f.status !== 'draft' ? <Link href={`/crm/whatsapp/campaigns/${f.id}`} className={look}>{inside}</Link>
                  : can ? <button type="button" onClick={() => setEdit(followOf(f))} className={look}>{inside}</button> : <div className="flex items-center gap-3 py-3">{inside}</div>}
              </li>
            );
          })}
        </ul>
      ) : null}
      {edit ? <FollowDialog c={c} from={edit} taken={alive.filter((f) => f.id !== edit.id).map((f) => f.days ?? 0)} onClose={async () => { setEdit(null); await onChanged(); }} /> : null}
    </section>
  );
}

function Row({ f, limit }: { f: Campaign; limit: number | null }) {
  const s = campaignState(f.status);
  const n = f.numbers;
  const line = f.status === 'draft' ? 'Not sent yet'
    : f.status === 'paused' ? f.why ?? 'You paused it.'
      : f.status === 'scheduled' && f.startAt ? `Starts ${day(f.startAt)}, for up to ${num(f.people ?? 0)} people`
        : f.status === 'sending' ? waitsText(f, limit) ?? `${num(n.sent)} sent`
          : `${num(n.sent)} sent${n.sent ? `, ${share(n.read, n.sent)} opened, ${share(n.replied, n.sent)} replied` : ''}`;
  return (
    <>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1"><span className="text-sm font-bold">{followText(f)}</span><TonePill tone={s.tone}>{s.label}</TonePill></span>
        <span className="mt-0.5 block text-xs text-muted" suppressHydrationWarning>{line}</span>
      </span>
      <ChevronRight className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
    </>
  );
}

/** Saves itself as a draft, so the database says who is left and what it costs. */
function FollowDialog({ c, from, taken, onClose }: { c: CampaignResult; from: FollowForm; taken: number[]; onClose: () => Promise<void> }) {
  const templates = c.templates.filter((t) => !cannotSend(t));
  const [f, setF] = useState(from);
  const [look, setLook] = useState<CampaignLook | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = useRef<string | null>(from.id);
  const turn = useRef(0);
  const line = useRef<Promise<unknown>>(Promise.resolve());
  const store = useCallback((v: FollowForm, mine: number) => {
    line.current = line.current.then(async () => {
      if (mine !== turn.current) return;
      const sb = createClient();
      const { data, error } = await sb.rpc('whatsapp_follow_save', { p_parent: c.id, p_follow: id.current, p_draft: followDraft(v) });
      if (!error) id.current = data as string;
      const got = error ? null : await sb.rpc('whatsapp_campaign_check', { p_campaign: id.current });
      if (mine !== turn.current) return;
      const no = error ?? got?.error;
      if (no) setErr(no.message);
      else setLook(got!.data as CampaignLook);
    }).catch(() => {
      if (mine === turn.current) setErr('Could not save. Check your internet and try again.');
    });
  }, [c.id]);
  useEffect(() => {
    const mine = ++turn.current;
    setLook(null);
    setErr(null);
    // Nothing is kept until a message was picked.
    if (!f.templateId) return;
    const t = window.setTimeout(() => store(f, mine), 500);
    return () => window.clearTimeout(t);
  }, [f, store]);

  const t = templates.find((x) => x.id === f.templateId) ?? null;
  const missing = !t ? 'Pick a message.' : valuesProblem(t, f.values)?.text ?? null;
  const problem = missing ?? look?.problem ?? (look && look.people === 0 ? 'Nobody is left for this follow-up.' : null);
  const cost = look ? costText(look.cost, look.currency) : null;
  const left = look ? outLines(look.out, look.category, 0) : [];
  // Everyone's day counts from their own first message, so this is about the earliest.
  const passed = !!c.startedAt && Date.parse(c.startedAt) + f.days * 86_400_000 <= Date.now();

  const send = async () => {
    if (!look || problem || busy) return;
    setBusy(true);
    setErr(null);
    const { error } = await createClient().rpc('whatsapp_campaign_go', { p_campaign: id.current, p_people: look.people, p_cost: look.cost });
    if (!error) return onClose();
    setBusy(false);
    setErr(error.message);
    store(f, ++turn.current);
  };
  const leave = async () => {
    // Opened and closed again: no draft stays behind. An older draft does.
    ++turn.current;
    await line.current;
    if (!from.id && id.current) await createClient().rpc('whatsapp_campaign_do', { p_campaign: id.current, p_what: 'delete' });
    await onClose();
  };
  const remove = async () => {
    ++turn.current;
    await line.current;
    if (id.current) await createClient().rpc('whatsapp_campaign_do', { p_campaign: id.current, p_what: 'delete' });
    await onClose();
  };
  return (
    <CrmDialog wide title="Add a follow-up" busy={busy} onClose={() => void leave()} onSubmit={() => void send()} foot={
      <>
        {from.id ? <button type="button" disabled={busy} onClick={() => void remove()} className="btn btn-ghost">Delete</button> : null}
        <button type="submit" disabled={!!problem || !look || busy} className="btn btn-bolt ml-auto">{busy ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />}Turn it on</button>
      </>
    }>
      <div className="mt-3 max-h-[60dvh] space-y-3 overflow-y-auto pr-1">
        {templates.length ? <FollowFields value={f} templates={templates} taken={taken} onChange={setF} /> : <p className="text-sm text-soft">You need a template that Meta approved. <Link href={`/crm/whatsapp/templates?number=${c.channelId}`} className="font-bold text-ink underline underline-offset-2">Write one</Link></p>}
        <div className="rounded-2xl bg-surface px-4 py-3 text-sm text-soft" aria-live="polite">
          {missing ? missing : problem && look ? problem : !look ? (err ? 'Not ready yet.' : 'Counting the people ...') : (
            <>
              <p>Up to <b className="text-ink">{num(look.people)} {look.people === 1 ? 'person' : 'people'}</b>, about <b className="text-ink">{cost}</b> at most.</p>
              <p className="mt-1 text-xs">{passed ? 'That many days have passed for the first people, so it starts soon.' : 'Everyone gets it that many days after their own first message.'} Sosial looks again right before each message goes out.</p>
            </>
          )}
          {look && left.length ? <p className="mt-2 text-xs text-muted">Left out: {left.join('; ')}.</p> : null}
        </div>
        {err ? <p className={errorBox} role="alert">{err}</p> : null}
      </div>
    </CrmDialog>
  );
}

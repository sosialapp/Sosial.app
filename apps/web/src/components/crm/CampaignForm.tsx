'use client';

/**
 * A new campaign (p376): who, which message, when. It saves itself as a draft
 * and asks the database each time who gets it and what Meta charges, so the
 * numbers on the page are the ones the send button uses.
 */

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Check, Info, LoaderCircle, Plus, Send, Smartphone } from '@/components/icons';
import { errorBox } from '@/components/community/parts';
import { FollowCard, FollowFields, TemplateFields } from '@/components/crm/CampaignMessage';
import CrmDialog, { fieldLabel, fieldText } from '@/components/crm/CrmDialog';
import CrmFrame from '@/components/crm/CrmFrame';
import TemplateBubble from '@/components/crm/TemplateBubble';
import SegmentedPills from '@/components/ui/segmented-pills';
import {
  daysFor, emptyForm, followDraft, followText, formOf, hourText, MAX_FOLLOW, newFollow, outLines, toDraft, valuesAs, valuesProblem,
  type Campaign, type CampaignForm, type CampaignLook, type CampaignResult, type CampaignsData,
} from '@/lib/campaigns';
import { STAGES, toLocalInput } from '@/lib/customerCards';
import { BANDS, CHAT_FILTERS, cleanRules, rulesText, sameRules, type Rules } from '@/lib/leads';
import { createClient } from '@/lib/supabase/client';
import { priceText, templatePhoto } from '@/lib/templates';
import { costText } from '@/lib/whatsapp';
import { cannotSend, filled, titleOf } from '@/lib/whatsappTemplates';

const card = 'min-w-0 rounded-3xl bg-card p-4 sm:p-5';
const note = 'rounded-2xl bg-surface px-4 py-3 text-xs text-soft';
const PHONE_KEY = 'sosial.wa.test-phone';
const num = (n: number) => n.toLocaleString('en');

function Choice({ on, onClick, title, sub }: { on: boolean; onClick: () => void; title: string; sub?: string }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={`flex w-full items-center gap-3 rounded-2xl border-2 px-4 py-3 text-left transition ${on ? 'border-[var(--wa-green)] bg-[var(--wa-tint)]' : 'border-transparent bg-surface hover:brightness-[0.98] dark:hover:brightness-110'}`}>
      <span className="min-w-0 flex-1"><span className="block truncate text-sm font-bold">{title}</span>{sub ? <span className="line-clamp-2 text-xs text-muted">{sub}</span> : null}</span>
      <span className={`grid h-5 w-5 shrink-0 place-items-center rounded-full ${on ? 'bg-[var(--wa-green)] text-white' : 'border border-line'}`}>{on ? <Check className="h-3 w-3" aria-hidden="true" /> : null}</span>
    </button>
  );
}
function Toggles({ label, options, value, onChange }: { label: string; options: { value: string; label: string }[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <div role="group" aria-label={label}>
      <span className={fieldLabel}>{label}</span>
      <div className="flex flex-wrap gap-1.5">
        {options.map((o) => {
          const on = value.includes(o.value);
          return <button key={o.value} type="button" aria-pressed={on} onClick={() => onChange(on ? value.filter((v) => v !== o.value) : [...value, o.value])} className={`rounded-full border px-3 py-1.5 text-xs font-bold transition ${on ? 'border-ink bg-ink text-paper' : 'border-line text-soft hover:border-ink hover:text-ink'}`}>{o.label}</button>;
        })}
      </div>
    </div>
  );
}
function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <section className={card}>
      <h2 className="flex items-center gap-2.5 text-base font-bold"><span className="grid h-6 w-6 place-items-center rounded-full bg-ink text-xs text-paper" aria-hidden="true">{n}</span>{title}</h2>
      <div className="mt-4 space-y-3">{children}</div>
    </section>
  );
}

export default function CampaignFormView({ data, from, onClose, onStarted }: {
  data: CampaignsData;
  from: Campaign | null;
  onClose: () => Promise<void>;
  onStarted: (id: string) => void;
}) {
  const [form, setForm] = useState<CampaignForm>(() => (from ? formOf(from) : emptyForm()));
  const groups = useMemo(() => data.groups.filter((g) => !g.rules.channel || g.rules.channel === data.id), [data.groups, data.id]);
  const [who, setWho] = useState<string>(() => {
    const a = from?.audience ?? {};
    return sameRules(a, {}) ? 'all' : groups.find((g) => sameRules(g.rules, a))?.id ?? 'own';
  });
  const [later, setLater] = useState(!!from?.startAt);
  const [look, setLook] = useState<CampaignLook | null>(null);
  /** The numbers on the page belong to what is on the page. */
  const [fresh, setFresh] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [sure, setSure] = useState(false);
  const [testing, setTesting] = useState(false);
  const [busy, setBusy] = useState<'close' | 'send' | null>(null);
  useEffect(() => {
    document.getElementById('cmp-top')?.scrollIntoView({ block: 'center' });
  }, []);

  const templates = useMemo(() => data.templates.filter((t) => !cannotSend(t)), [data.templates]);
  const t = templates.find((x) => x.id === form.templateId) ?? null;
  const set = (patch: Partial<CampaignForm>) => {
    setErr(null);
    setForm((f) => ({ ...f, ...patch }));
  };

  /* Saving: one at a time, the newest wins. */
  const id = useRef<string | null>(from?.id ?? null);
  /** Saved follow-ups: which one on the page is which in the database. */
  const follows = useRef(new Map(form.followUps.flatMap((f) => (f.id ? [[f.key, f.id] as const] : []))));
  const turn = useRef(0);
  const line = useRef<Promise<unknown>>(Promise.resolve());
  const waiting = useRef<number | undefined>(undefined);
  const start = useRef(form);
  const store = useCallback((f: CampaignForm, mine: number): Promise<boolean> => {
    const job = line.current.then(async () => {
      if (mine !== turn.current) return true;
      const sb = createClient();
      const { data: saved, error } = await sb.rpc('whatsapp_campaign_save', { p_channel: data.id, p_campaign: id.current, p_draft: toDraft(f) });
      if (error) {
        if (mine === turn.current) setErr(error.message);
        return false;
      }
      if (!id.current) {
        id.current = saved as string;
        window.history.replaceState(null, '', `/crm/whatsapp/campaigns?number=${data.id}&draft=${id.current}`);
      }
      // Removed ones first: there is room for three.
      for (const [key, old] of [...follows.current]) {
        if (f.followUps.some((x) => x.key === key)) continue;
        await sb.rpc('whatsapp_campaign_do', { p_campaign: old, p_what: 'delete' });
        follows.current.delete(key);
      }
      for (const x of f.followUps) {
        const { data: kept, error: wrong } = await sb.rpc('whatsapp_follow_save', { p_parent: id.current, p_follow: follows.current.get(x.key) ?? null, p_draft: followDraft(x) });
        if (wrong) {
          if (mine === turn.current) setErr(wrong.message);
          return false;
        }
        follows.current.set(x.key, kept as string);
      }
      const { data: got, error: no } = await sb.rpc('whatsapp_campaign_check', { p_campaign: id.current });
      if (mine !== turn.current) return true;
      if (no) setErr(no.message);
      else {
        setLook(got as CampaignLook);
        setFresh(true);
      }
      return true;
    }).catch(() => {
      if (mine === turn.current) setErr('Could not save. Check your internet and try again.');
      return false;
    });
    line.current = job;
    return job;
  }, [data.id]);
  useEffect(() => {
    // A new one is not kept until something was picked.
    if (form === start.current && !id.current) return;
    const wait = form === start.current ? 0 : 600;
    const mine = ++turn.current;
    setFresh(false);
    waiting.current = window.setTimeout(() => {
      waiting.current = undefined;
      void store(form, mine);
    }, wait);
    return () => window.clearTimeout(waiting.current);
  }, [form, store]);

  const close = async () => {
    setBusy('close');
    if (waiting.current !== undefined) {
      window.clearTimeout(waiting.current);
      waiting.current = undefined;
      if (!(await store(form, turn.current))) return setBusy(null);
    }
    await line.current;
    await onClose();
  };
  const passed = later && !!form.startAt && Date.parse(form.startAt) <= Date.now();
  const missing = !t ? 'Pick a message.' : valuesProblem(t, form.values)?.text ?? (later && !form.startAt ? 'Pick a day and time.' : passed ? 'The time you picked is over. Pick a later one.' : !form.name.trim() ? 'Give the campaign a name.' : null);
  const unready = form.followUps.map((f, i) => {
    const x = templates.find((y) => y.id === f.templateId);
    const text = x ? valuesProblem(x, f.values)?.text : 'Pick a message.';
    return text ? `Follow-up ${i + 1}: ${text}` : null;
  }).find(Boolean);
  const clash = look?.followUps?.find((f) => f.problem)?.problem;
  const problem = missing ?? look?.problem ?? unready ?? clash ?? (look && look.people === 0 ? 'Nobody in this group can get this message.' : null);
  /** What the follow-ups can cost on top, if nobody opens or answers. */
  const more = (look?.followUps ?? []).reduce((a, f) => a + Number(f.cost), 0);
  const send = async () => {
    if (!look || !fresh || problem || busy) return;
    setBusy('send');
    setErr(null);
    const { error } = await createClient().rpc('whatsapp_campaign_go', { p_campaign: id.current, p_people: look.people, p_cost: look.cost + more });
    if (!error) return onStarted(id.current!);
    setBusy(null);
    setSure(false);
    setErr(error.message);
    // The group or the price moved: show the new numbers.
    void store(form, ++turn.current);
  };

  const rules = form.audience;
  const own = (patch: Rules) => set({ audience: cleanRules({ ...rules, ...patch }) });
  const days = look ? daysFor(look.people, form, look.limit, look.left) : 1;
  const cost = look ? costText(look.cost, look.currency) : null;
  const people = look ? `${num(look.people)} ${look.people === 1 ? 'person' : 'people'}` : '';

  return (
    <CrmFrame title="campaigns">
      <div id="cmp-top" className="mb-3 flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => void close()} disabled={!!busy} className="inline-flex h-9 items-center gap-1.5 rounded-full bg-card px-3.5 text-xs font-bold text-soft transition hover:text-ink">
          {busy === 'close' ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />}All campaigns
        </button>
        <span className="text-xs text-muted">Saved as a draft while you work. Nothing goes out until you press send.</span>
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-4">
          <section className={card}>
            <label className="block">
              <span className={fieldLabel}>Name, only for you</span>
              <input value={form.name} onChange={(e) => set({ name: e.target.value })} maxLength={60} placeholder="Raya offer" className={fieldText} />
            </label>
          </section>

          <Step n={1} title="Who gets it">
            <div className="grid gap-2 sm:grid-cols-2">
              <Choice on={who === 'all'} onClick={() => { setWho('all'); set({ audience: {} }); }} title="Everyone" sub="All leads and customers on this number" />
              {groups.map((g) => <Choice key={g.id} on={who === g.id} onClick={() => { setWho(g.id); set({ audience: g.rules }); }} title={g.name} sub={rulesText(g.rules, () => data.name ?? undefined)} />)}
              <Choice on={who === 'own'} onClick={() => setWho('own')} title="Pick now" sub={who === 'own' ? rulesText(rules, () => data.name ?? undefined) : 'By heat, stage or last message'} />
            </div>
            {who === 'own' ? (
              <div className="space-y-3 rounded-2xl bg-surface p-4">
                <Toggles label="Heat" options={[...BANDS].reverse().map((b) => ({ value: b.value, label: b.label })).concat({ value: 'none' as never, label: 'Not set' })} value={rules.heat ?? []} onChange={(v) => own({ heat: v as Rules['heat'] })} />
                <Toggles label="Stage" options={STAGES} value={rules.stage ?? []} onChange={(v) => own({ stage: v as Rules['stage'] })} />
                <label className="block">
                  <span className={fieldLabel}>Last message</span>
                  <select value={rules.chat ?? ''} onChange={(e) => own({ chat: (e.target.value || undefined) as Rules['chat'] })} className={fieldText}>
                    <option value="">Any time</option>
                    {CHAT_FILTERS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                  </select>
                </label>
              </div>
            ) : null}
            <label className="block">
              <span className={fieldLabel}>Leave out people who got a campaign in the last</span>
              <select value={form.restDays} onChange={(e) => set({ restDays: Number(e.target.value) })} className={fieldText}>
                {[...new Set([0, 1, 3, 7, 14, 30, form.restDays])].sort((a, b) => a - b).map((d) => <option key={d} value={d}>{d === 0 ? 'Leave nobody out' : d === 1 ? 'Day' : `${d} days`}</option>)}
              </select>
            </label>
            <p className="text-xs text-muted">Make groups or add a list under <Link href="/crm/leads" className="font-bold text-soft underline underline-offset-2">Leads</Link>.</p>
          </Step>

          <Step n={2} title="Message">
            {templates.length === 0 ? (
              <p className="text-sm text-soft">{data.waiting ? 'Meta is still checking your template.' : 'You need a template that Meta approved.'} <Link href={`/crm/whatsapp/templates?number=${data.id}`} className="font-bold text-ink underline underline-offset-2">{data.waiting ? 'See templates' : 'Write one'}</Link></p>
            ) : (
              <TemplateFields id="cv" templates={templates} templateId={form.templateId} values={form.values} onChange={(v, picked) => set({ ...v, ...(picked && !form.name.trim() ? { name: titleOf(picked.name).slice(0, 60) } : {}) })} />
            )}
          </Step>

          <Step n={3} title="When">
            <SegmentedPills ariaLabel="When" value={later ? 'later' : 'now'} onChange={(v) => {
              setLater(v === 'later');
              set({ startAt: v === 'later' ? new Date(Math.ceil((Date.now() + 3_600_000) / 3_600_000) * 3_600_000).toISOString() : null });
            }} options={[{ value: 'now' as const, label: 'Right away' }, { value: 'later' as const, label: 'Pick a time' }]} />
            {later ? (
              <label className="block">
                <span className={fieldLabel}>Day and time, on your clock</span>
                <input type="datetime-local" value={form.startAt ? toLocalInput(new Date(form.startAt)) : ''} onChange={(e) => set({ startAt: e.target.value ? new Date(e.target.value).toISOString() : null })} className={fieldText} />
              </label>
            ) : null}
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="block">
                <span className={fieldLabel}>Not before</span>
                <select value={form.fromHour} onChange={(e) => set({ fromHour: Number(e.target.value), toHour: Math.max(form.toHour, Number(e.target.value) + 1) })} className={fieldText}>
                  {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{h === 0 ? 'midnight' : hourText(h)}</option>)}
                </select>
              </label>
              <label className="block">
                <span className={fieldLabel}>Not after</span>
                <select value={form.toHour} onChange={(e) => set({ toHour: Number(e.target.value) })} className={fieldText}>
                  {Array.from({ length: 24 - form.fromHour }, (_, i) => form.fromHour + 1 + i).map((h) => <option key={h} value={h}>{hourText(h)}</option>)}
                </select>
              </label>
              <label className="block">
                <span className={fieldLabel}>Speed</span>
                <select value={form.perHour ?? ''} onChange={(e) => set({ perHour: e.target.value ? Number(e.target.value) : null })} className={fieldText}>
                  <option value="">As fast as is safe</option>
                  {[...new Set([50, 100, 250, 500, 1000, ...(form.perHour ? [form.perHour] : [])])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{num(n)} an hour</option>)}
                </select>
              </label>
            </div>
            <p className="text-xs text-muted">These hours are in {data.zone.replace(/_/g, ' ')} time. A slower speed gives you time to answer the replies.</p>
          </Step>

          {templates.length ? (
            <Step n={4} title="Follow-ups, if you like">
              <p className="text-sm text-soft">Write again to people who did not open it or did not reply. It stops for everyone who replies, buys or says stop.</p>
              {form.followUps.map((f, i) => (
                <FollowCard key={f.key} n={i + 1} onRemove={() => set({ followUps: form.followUps.filter((x) => x.key !== f.key) })}>
                  <FollowFields value={f} templates={templates} taken={form.followUps.filter((x) => x.key !== f.key).map((x) => x.days)} onChange={(v) => set({ followUps: form.followUps.map((x) => (x.key === f.key ? v : x)) })} />
                </FollowCard>
              ))}
              {form.followUps.length < MAX_FOLLOW ? <button type="button" onClick={() => set({ followUps: [...form.followUps, newFollow(form.followUps.map((f) => f.days))] })} className="btn btn-ghost btn-sm"><Plus className="h-4 w-4" aria-hidden="true" />Add a follow-up</button> : null}
              {form.followUps.length ? <p className="text-xs text-muted">Each person&apos;s days count from their own first message. Meta may hold back promotions for people who rarely open them.</p> : null}
            </Step>
          ) : null}
        </div>

        <aside className="space-y-4 lg:sticky lg:top-4">
          <section className={card} aria-busy={!fresh && !!look}>
            <div className="flex items-center gap-2"><h2 className="flex-1 text-base font-bold">Before you send</h2>{!fresh && look ? <LoaderCircle className="h-4 w-4 animate-spin text-muted" aria-label="Counting" /> : null}</div>
            {!look ? <p className="mt-2 text-sm text-muted">Pick a group and a message to see who gets it and what it costs.</p> : (
              <div className={`transition-opacity ${fresh ? '' : 'opacity-50'}`}>
                <dl className="mt-3 grid grid-cols-2 gap-3">
                  <div><dt className="text-xs font-bold text-muted">People</dt><dd className="text-2xl font-extrabold tracking-tight">{num(look.people)}</dd></div>
                  <div><dt className="text-xs font-bold text-muted">Meta charges about</dt><dd className="text-2xl font-extrabold tracking-tight">{cost}</dd></div>
                </dl>
                {form.followUps.length && look.followUps?.length ? <p className="mt-2 text-xs text-soft">Follow-ups: up to <b className="text-ink">{costText(more, look.currency)}</b> more, if nobody opens or answers.</p> : null}
                {t && look.markets.length > 1 ? (
                  <ul className="mt-2 space-y-0.5 text-xs text-muted">
                    {look.markets.slice(0, 4).map((m) => <li key={m.market} className="flex justify-between gap-3"><span className="truncate">{m.market === 'Other' ? 'Other countries' : m.market}, {num(m.people)}</span><span className="shrink-0 tabular-nums">{costText(m.cost, look.currency)}</span></li>)}
                  </ul>
                ) : null}
                {outLines(look.out, look.category, form.restDays).length ? (
                  <div className="mt-3 text-xs text-soft">
                    <p className="font-bold">Left out, {num(look.found - look.people)} of {num(look.found)}</p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4">{outLines(look.out, look.category, form.restDays).map((l) => <li key={l}>{l}</li>)}</ul>
                  </div>
                ) : null}
                {look.people > 0 && days > 1 ? <p className={`${note} mt-3`}>This takes about {days} days{look.limit === null ? ' at this speed' : `. Meta lets you write to ${num(look.limit)} people a day${look.left !== null && look.left < look.limit ? `, and ${num(look.left)} are left today` : ''}`}.</p> : null}
              </div>
            )}
            {err ? <p className={`${errorBox} mt-3`} role="alert">{err}</p> : null}
            {data.card === false ? <p className={`${errorBox} mt-3`}>Meta has no card for this number, so campaigns cannot be paid. Add one in WhatsApp Manager first.</p> : null}
            {problem && (look || missing) ? <p className="mt-3 flex gap-2 text-xs text-soft"><Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />{problem}</p> : null}
            <button type="button" disabled={!!problem || !fresh || !look || !!busy} onClick={() => setSure(true)} className="btn btn-bolt mt-4 w-full"><Send className="h-4 w-4" aria-hidden="true" />{later ? 'Plan it' : 'Send'}{look && look.people ? ` to ${people}` : ''}</button>
            <button type="button" disabled={!t || !!valuesProblem(t, form.values) || !!busy} onClick={() => setTesting(true)} className="btn btn-ghost mt-2 w-full"><Smartphone className="h-4 w-4" aria-hidden="true" />Send me a test</button>
            <p className="mt-3 text-xs text-muted">Meta charges your card. Sosial adds nothing on top.</p>
          </section>
          {t ? (
            <section className="rounded-3xl bg-card p-4">
              <h2 className="px-1 text-xs font-bold text-muted">What a customer called Aina sees</h2>
              <div className="mt-2 rounded-2xl bg-paper px-4 py-4"><div className="ml-auto w-fit max-w-full"><TemplateBubble view={filled(t, valuesAs(form.values, 'Aina'))} photo={templatePhoto(data.id, t)} fileName={t.file?.name} /></div></div>
            </section>
          ) : null}
        </aside>
      </div>

      {sure && look ? (
        <CrmDialog
          title={later ? 'Plan this campaign?' : 'Send this campaign?'}
          busy={busy === 'send'}
          onClose={() => setSure(false)}
          onSubmit={() => void send()}
          foot={
            <>
              <button type="button" disabled={!!busy} onClick={() => setSure(false)} className="btn btn-ghost">Not yet</button>
              <button type="submit" disabled={!!busy || !fresh} className="btn btn-bolt ml-auto">{busy === 'send' ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}{later ? 'Plan it' : 'Send now'}</button>
            </>
          }
        >
          <ul className="mt-3 space-y-2 text-sm text-soft">
            <li><b className="text-ink">{people}</b> {look.people === 1 ? 'gets' : 'get'} &quot;{t ? titleOf(t.name) : ''}&quot;.</li>
            <li>Meta charges your card about <b className="text-ink">{cost}</b>{form.followUps.length ? <>, and up to <b className="text-ink">{costText(more, look.currency)}</b> more for follow-ups</> : null}.</li>
            {[...form.followUps].sort((a, b) => a.days - b.days).map((f) => <li key={f.key}>{followText(f)}: they get &quot;{titleOf(templates.find((x) => x.id === f.templateId)?.name ?? '')}&quot;.</li>)}
            <li>{later && form.startAt ? `It starts ${new Date(form.startAt).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' })}` : 'It starts now'}, between {form.fromHour === 0 ? 'midnight' : hourText(form.fromHour)} and {hourText(form.toHour)}{days > 1 ? `, over about ${days} days` : ''}.</li>
            <li>The first 20 go out, then Sosial checks that they arrive before it sends the rest. You can pause at any time. A message that is out cannot be taken back.</li>
          </ul>
        </CrmDialog>
      ) : null}
      {testing && t ? <TestDialog channelId={data.id} templateId={t.id} values={form.values} price={priceText(data.prices, t.category)} onClose={() => setTesting(false)} /> : null}
    </CrmFrame>
  );
}

/** One message to your own phone, and whether it arrived. */
function TestDialog({ channelId, templateId, values, price, onClose }: { channelId: string; templateId: string; values: Record<string, string>; price: string | null; onClose: () => void }) {
  const [phone, setPhone] = useState(() => {
    try {
      return window.localStorage.getItem(PHONE_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [state, setState] = useState<string | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);

  const send = async () => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    setState('On its way. This can take a minute.');
    const sb = createClient();
    const { data: id, error } = await sb.rpc('whatsapp_campaign_test', { p_channel: channelId, p_template: templateId, p_values: values, p_phone: phone, p_name: null });
    if (error) {
      setBusy(false);
      setState(null);
      return setErr(error.message);
    }
    try {
      window.localStorage.setItem(PHONE_KEY, phone);
    } catch { /* private window */ }
    for (let i = 0; i < 40 && live.current; i++) {
      await new Promise((r) => setTimeout(r, 3000));
      const { data } = await sb.rpc('whatsapp_campaign_get', { p_campaign: id });
      const c = data as CampaignResult | null;
      if (!live.current) return;
      if (c?.numbers.failed) {
        setBusy(false);
        setState(null);
        return setErr(c.reasons[0]?.reason ?? 'WhatsApp did not deliver it.');
      }
      if (c?.numbers.delivered) {
        setBusy(false);
        return setState('It arrived on your phone.');
      }
      if (c?.numbers.sent) setState('Sent. Waiting to hear that it arrived.');
    }
    if (live.current) {
      setBusy(false);
      setState('No answer from WhatsApp yet. Look at your phone.');
    }
  };
  return (
    <CrmDialog title="Send me a test" onClose={onClose} onSubmit={() => void send()} foot={
      <>
        <span className="min-w-0 flex-1 text-xs text-muted">{price ? `Meta charges about ${price}` : ''}</span>
        <button type="submit" disabled={busy || !phone.trim()} className="btn btn-bolt">{busy ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}Send test</button>
      </>
    }>
      <label className="mt-3 block">
        <span className={fieldLabel}>Your phone number, with the country code</span>
        <input data-first type="tel" autoComplete="tel" value={phone} onChange={(e) => { setErr(null); setPhone(e.target.value); }} maxLength={24} placeholder="+60 12 345 6789" className={fieldText} />
      </label>
      {state ? <p role="status" className="mt-3 rounded-2xl bg-[var(--wa-tint)] px-4 py-3 text-sm font-bold text-[var(--wa-text)]">{state}</p> : null}
      {err ? <p className={`${errorBox} mt-3`} role="alert">{err}</p> : null}
    </CrmDialog>
  );
}

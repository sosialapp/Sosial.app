'use client';

/** WhatsApp templates (p375): the list with what Meta said about each, and the editor. */

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, Info, LoaderCircle, Plus, RefreshCw } from '@/components/icons';
import { errorBox } from '@/components/community/parts';
import CrmDialog from '@/components/crm/CrmDialog';
import CrmFrame from '@/components/crm/CrmFrame';
import TemplateBubble from '@/components/crm/TemplateBubble';
import TemplateEditor from '@/components/crm/TemplateEditor';
import TonePill from '@/components/crm/TonePill';
import SegmentedPills from '@/components/ui/segmented-pills';
import { createClient } from '@/lib/supabase/client';
import { CATEGORY_NAMES, STARTERS, askTemplates, canChange, emptyDraft, priceText, starterDraft, stateOf, templatePhoto, type Template, type TemplatesData } from '@/lib/templates';
import { asText, draftOf, filled, languageName, reasonText, titleOf, type TemplateDraft } from '@/lib/whatsappTemplates';

type Editing = { draft: TemplateDraft; from: Template | null };
type Filter = 'all' | 'approved' | 'pending' | 'other';
const inFilter = (f: Filter, status: string): boolean =>
  f === 'all' || (f === 'other' ? status !== 'approved' && status !== 'pending' : status === f);

export default function WhatsappTemplates({ initial, numbers }: { initial: TemplatesData; numbers: { id: string; label: string }[] }) {
  const router = useRouter();
  const [data, setData] = useState(initial);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState<Editing | null>(null);
  const [view, setView] = useState<Template | null>(null);
  const [filter, setFilter] = useState<Filter>('all');

  // The list and the editor take each other's place: start at the top.
  const was = useRef(edit);
  useEffect(() => {
    if (was.current !== edit) document.getElementById('tpl-top')?.scrollIntoView({ block: 'center' });
    was.current = edit;
  }, [edit]);

  const load = useCallback(async () => {
    const { data: d, error } = await createClient().rpc('whatsapp_templates_get', { p_channel: initial.id });
    if (error) setErr(error.message);
    else setData(d as TemplatesData);
  }, [initial.id]);
  const refresh = useCallback(async (quiet = false) => {
    if (!quiet) {
      setBusy(true);
      setErr(null);
    }
    const r = await askTemplates({ action: 'refresh', channel_id: initial.id });
    if (r.ok) await load();
    else if (!quiet) setErr(r.error ?? null);
    setBusy(false);
  }, [initial.id, load]);
  // Meta keeps the list, so look there once each time the page opens.
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current || initial.status !== 'connected') return;
    asked.current = true;
    void refresh(true);
  }, [refresh, initial.status]);

  const can = data.canManage && data.status === 'connected';
  const shown = data.templates.filter((t) => inFilter(filter, t.status));
  const count = (f: Filter) => data.templates.filter((t) => inFilter(f, t.status)).length;
  const start = (e: Editing) => {
    setErr(null);
    setNote(null);
    setView(null);
    setEdit(e);
  };

  if (edit) {
    return (
      <TemplateEditor
        channelId={data.id}
        initial={edit.draft}
        from={edit.from}
        prices={data.prices}
        onClose={() => setEdit(null)}
        onSaved={async () => {
          await load();
          setEdit(null);
          setNote('Sent to Meta. The answer usually comes within minutes, sometimes a day. You get an alert.');
        }}
      />
    );
  }

  const starters = (
    <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
      {STARTERS.map((s) => (
        <li key={s.key}>
          <button type="button" onClick={() => start({ draft: starterDraft(s, 'en'), from: null })} className="flex h-full w-full flex-col rounded-2xl bg-surface p-4 text-left transition hover:brightness-[0.98] dark:hover:brightness-110">
            <span className="flex w-full items-center gap-2"><span className="min-w-0 flex-1 truncate text-sm font-bold">{s.name}</span><span className="text-[11px] font-bold text-muted">{CATEGORY_NAMES[s.category]}</span></span>
            <span className="mt-1 line-clamp-2 text-xs text-muted">{s.en.replace(/\{\{(\w+)\}\}/g, (_, k: string) => `[${titleOf(k)}]`)}</span>
          </button>
        </li>
      ))}
    </ul>
  );

  return (
    <CrmFrame
      title="templates"
      actions={
        <>
          <button type="button" onClick={() => void refresh()} disabled={busy || data.status !== 'connected'} aria-label="Refresh" title="Read the list at Meta again" className="icon-btn"><RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" /></button>
          {can ? (
            <button type="button" onClick={() => start({ draft: emptyDraft(), from: null })} aria-label="New template" className="btn btn-bolt h-10 shrink-0 max-sm:w-10 max-sm:!px-0">
              <Plus className="h-4 w-4" aria-hidden="true" /><span className="max-sm:hidden">New template</span>
            </button>
          ) : null}
        </>
      }
    >
      <div id="tpl-top" className="mb-3 flex flex-wrap items-center gap-2">
        <Link href="/crm/whatsapp" className="inline-flex h-9 items-center gap-1.5 rounded-full bg-card px-3.5 text-xs font-bold text-soft transition hover:text-ink"><ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />WhatsApp</Link>
        {numbers.length > 1 ? (
          <select value={data.id} aria-label="Number" onChange={(e) => router.push(`/crm/whatsapp/templates?number=${e.target.value}`)} className="field h-9 !w-auto !py-0 text-base lg:text-sm">
            {numbers.map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}
          </select>
        ) : <span className="truncate text-xs text-muted">{data.name || data.phone}</span>}
      </div>
      {err ? <p className={`${errorBox} mb-3`} role="alert">{err}</p> : null}
      {note ? <p role="status" className="mb-3 rounded-2xl bg-[var(--wa-tint)] px-4 py-3 text-sm font-bold text-[var(--wa-text)]">{note}</p> : null}
      {data.status !== 'connected' ? <p className={`${errorBox} mb-3`}>This number is not connected, so templates cannot be changed or sent. <Link href="/crm/whatsapp" className="font-bold underline">Connect it again</Link></p> : null}

      {data.templates.length === 0 ? (
        <section className="rounded-3xl bg-card p-5 sm:p-7">
          <h2 className="font-display text-xl font-extrabold tracking-tight">Write to customers after 24 hours</h2>
          <p className="mt-1.5 max-w-xl text-sm text-soft">WhatsApp closes a chat 24 hours after the last message of your customer. After that only a template can go out: a message Meta checked before.</p>
          {can ? <><p className="mb-3 mt-6 text-sm font-bold">Start with one of these</p>{starters}</> : <p className="mt-4 text-sm text-muted">Ask an owner or admin of your team to make one.</p>}
        </section>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
            <SegmentedPills
              ariaLabel="Which templates"
              value={filter}
              onChange={setFilter}
              options={[
                { value: 'all' as const, label: `All ${count('all')}` },
                { value: 'approved' as const, label: `Approved ${count('approved')}` },
                { value: 'pending' as const, label: `Checking ${count('pending')}` },
                { value: 'other' as const, label: `Other ${count('other')}` },
              ]}
            />
          </div>
          <ul className="overflow-hidden rounded-3xl bg-card">
            {shown.length === 0 ? <li className="px-5 py-8 text-center text-sm text-muted">Nothing here.</li> : null}
            {shown.map((t) => {
              const s = stateOf(t.status);
              const bad = t.status === 'rejected';
              return (
                <li key={t.id} className="border-b border-line-soft last:border-0">
                  <button type="button" onClick={() => setView(t)} className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition hover:bg-surface sm:px-5">
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="min-w-0 truncate text-sm font-bold">{titleOf(t.name)}</span>
                        <TonePill tone={s.tone}>{s.label}</TonePill>
                      </span>
                      <span className={`mt-0.5 block text-xs ${bad ? 'text-[#9F2F2D] dark:text-[#f2a8a8]' : 'truncate text-muted'}`}>{bad ? reasonText(t.reason ?? null, t.advice ?? null) : asText(filled(t, {})).replace(/\s+/g, ' ')}</span>
                    </span>
                    <span className="shrink-0 text-right text-xs text-muted max-sm:hidden"><span className="block font-bold text-soft">{CATEGORY_NAMES[t.category] ?? t.category}</span>{languageName(t.language)}</span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
          <p className="mt-3 flex gap-2 px-2 text-xs text-muted"><Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /><span>Meta charges your card for every template{data.prices.market === 'Other' ? '' : ` to ${data.prices.market}`}: about {priceText(data.prices, 'utility') ?? 'a little'} for an update and {priceText(data.prices, 'marketing') ?? 'more'} for a promotion. Sosial adds nothing on top.</span></p>
          {can ? <><p className="mb-3 mt-7 px-1 text-sm font-bold">Start with one of these</p><div className="rounded-3xl bg-card p-3">{starters}</div></> : null}
        </>
      )}
      {view ? (
        <Details
          t={view}
          channelId={data.id}
          can={can}
          onClose={() => setView(null)}
          onEdit={(draft, from) => start({ draft, from })}
          onDeleted={async () => {
            setView(null);
            await load();
          }}
        />
      ) : null}
    </CrmFrame>
  );
}

function Details({ t, channelId, can, onClose, onEdit, onDeleted }: {
  t: Template;
  channelId: string;
  can: boolean;
  onClose: () => void;
  onEdit: (draft: TemplateDraft, from: Template | null) => void;
  onDeleted: () => Promise<void>;
}) {
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const s = stateOf(t.status);
  const draft = draftOf(t as Template & { category: string });
  const remove = async () => {
    setBusy(true);
    setErr(null);
    const r = await askTemplates({ action: 'delete', channel_id: channelId, template_id: t.id });
    if (r.ok) return onDeleted();
    setErr(r.error ?? null);
    setBusy(false);
  };
  return (
    <CrmDialog
      title={titleOf(t.name)}
      busy={busy}
      onClose={onClose}
      foot={can ? (sure ? (
        <>
          <p className="min-w-0 flex-1 text-xs text-soft">{t.status === 'approved' ? 'This deletes it at Meta too. The name stays blocked for 30 days.' : 'This deletes it at Meta too.'}</p>
          <button type="button" onClick={() => setSure(false)} disabled={busy} className="btn btn-ghost btn-sm">Keep it</button>
          <button type="button" onClick={() => void remove()} disabled={busy} className="btn btn-sm bg-[#9F2F2D] text-white">{busy ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}Delete</button>
        </>
      ) : (
        <>
          {t.status === 'disabled' ? null : <button type="button" onClick={() => setSure(true)} className="btn btn-ghost btn-sm !text-[#9F2F2D] dark:!text-[#f2a8a8]">Delete</button>}
          <span className="flex-1" />
          {draft ? <button type="button" onClick={() => onEdit({ ...draft, name: `${draft.name} 2` }, null)} className="btn btn-ghost btn-sm">Make a copy</button> : null}
          {draft && canChange(t.status) ? <button type="button" onClick={() => onEdit(draft, t)} className="btn btn-primary btn-sm">Change</button> : null}
        </>
      )) : null}
    >
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted">
        <TonePill tone={s.tone}>{s.label}</TonePill>
        <span>{CATEGORY_NAMES[t.category] ?? t.category}</span><span aria-hidden="true">·</span><span>{languageName(t.language)}</span>
      </div>
      {t.status === 'rejected' ? <p className={`${errorBox} mt-3`}>{reasonText(t.reason ?? null, t.advice ?? null)}</p> : null}
      {t.status === 'paused' || t.status === 'disabled' ? <p className={`${errorBox} mt-3`}>{t.advice || 'Too many people reported it or did not read it.'}</p> : null}
      {t.next === 'marketing' ? <p className="mt-3 rounded-2xl bg-surface px-4 py-3 text-xs text-soft">Meta will soon treat this as a promotion. It then costs more, and people who said no to promotions do not get it.</p> : null}
      {t.status === 'approved' && (t.quality === 'red' || t.quality === 'yellow') ? <p className="mt-3 rounded-2xl bg-surface px-4 py-3 text-xs text-soft">Some people reported this message or did not like it. Change it before Meta pauses it.</p> : null}
      <div className="mt-3 max-h-[50dvh] overflow-y-auto rounded-2xl bg-paper px-5 py-4">
        <div className="ml-auto w-fit max-w-[92%]"><TemplateBubble view={filled(t, {})} photo={templatePhoto(channelId, t)} fileName={t.file?.name} /></div>
      </div>
      {!draft && can ? <p className="mt-3 text-xs text-muted">This one was made in WhatsApp Manager and can only be changed there.</p> : null}
      {err ? <p className={`${errorBox} mt-3`} role="alert">{err}</p> : null}
    </CrmDialog>
  );
}

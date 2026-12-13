'use client';

import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, Download, Table, Trash2 } from '@/components/icons';
import { answerText, type FormAnswer } from '@/lib/linkForms';

/**
 * A form block's Responses tab (p208): the answers visitors sent from the
 * live page, newest first, with downloads for attached files, a CSV of
 * everything, and delete. Reads /api/link/form/responses.
 */

type Answer = Omit<FormAnswer, 'value'> & { value: FormAnswer['value'] | { name: string; size: number; url: string | null } };
interface Response {
  id: string;
  created_at: string;
  country: string | null;
  answers: Answer[];
}

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const isFile = (v: Answer['value']): v is { name: string; size: number; url: string | null } => !!v && typeof v === 'object' && !Array.isArray(v) && 'url' in v;

export default function LinkFormResponses({ blockId }: { blockId: string }) {
  const [data, setData] = useState<{ total: number; responses: Response[] } | 'error' | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/link/form/responses?block=${blockId}`, { cache: 'no-store' });
      if (!res.ok) throw new Error();
      setData((await res.json()) as { total: number; responses: Response[] });
    } catch {
      setData('error');
    }
  }, [blockId]);

  useEffect(() => {
    void load();
  }, [load]);

  const remove = async (id: string) => {
    if (!window.confirm('Delete this response? Files attached to it are deleted too. This can’t be undone.')) return;
    setBusy(id);
    const res = await fetch('/api/link/form/responses', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }) }).catch(() => null);
    setBusy(null);
    if (res?.ok) setData((d) => (d && d !== 'error' ? { total: Math.max(0, d.total - 1), responses: d.responses.filter((r) => r.id !== id) } : d));
  };

  if (data === null) return <p className="text-sm text-muted">Loading responses…</p>;
  if (data === 'error') {
    return (
      <div className="space-y-2">
        <p className="text-sm text-muted">Couldn’t load the responses.</p>
        <button type="button" onClick={() => void load()} className="btn btn-ghost btn-sm">Try again</button>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 text-sm font-bold text-ink">
          {data.total} {data.total === 1 ? 'response' : 'responses'}
        </p>
        <button type="button" onClick={() => void load()} className="btn btn-ghost btn-sm">Refresh</button>
        {data.total ? (
          <>
            <a href={`/api/link/form/responses?block=${blockId}&format=xlsx&tz=${new Date().getTimezoneOffset()}`} className="btn btn-ghost btn-sm gap-1.5" download title="Download every response as an Excel file">
              <Table className="h-4 w-4" aria-hidden="true" />Excel
            </a>
            <a href={`/api/link/form/responses?block=${blockId}&format=csv`} className="btn btn-ghost btn-sm gap-1.5" download title="Download every response as a CSV file">
              <Download className="h-4 w-4" aria-hidden="true" />CSV
            </a>
          </>
        ) : null}
      </div>
      {data.total ? (
        <p className="text-[11px] text-muted">Excel opens in Excel, Numbers and Google Sheets with dates ready to sort. CSV suits other tools.</p>
      ) : null}
      {!data.responses.length ? (
        <p className="rounded-2xl bg-surface p-4 text-sm text-muted">No responses yet. Publish your page, and answers show here as people send the form.</p>
      ) : (
        <ul className="space-y-2">
          {data.responses.map((r) => {
            const first = r.answers.find((a) => !isFile(a.value));
            const expanded = open === r.id;
            return (
              <li key={r.id} className="rounded-2xl bg-surface">
                <button type="button" onClick={() => setOpen(expanded ? null : r.id)} aria-expanded={expanded} className="flex w-full items-center gap-3 px-3 py-2.5 text-left">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-ink">{first ? answerText(first.value as FormAnswer['value']) : 'Response'}</span>
                    <span className="block text-[11px] text-muted">{when(r.created_at)}{r.country ? ` · ${r.country}` : ''}</span>
                  </span>
                  <span className="text-xs font-semibold text-faint">{expanded ? 'Hide' : 'View'}</span>
                </button>
                {expanded ? (
                  <div className="space-y-2.5 border-t border-line px-3 py-3">
                    {r.answers.map((a) => (
                      <div key={a.id}>
                        <p className="text-[11px] font-bold uppercase tracking-wide text-faint">{a.label}</p>
                        {isFile(a.value) ? (
                          a.value.url ? (
                            <a href={a.value.url} className="text-sm font-semibold text-ink underline underline-offset-2" target="_blank" rel="noopener noreferrer">
                              {a.value.name} ({(a.value.size / 1024 / 1024).toFixed(1)} MB)
                            </a>
                          ) : (
                            <p className="text-sm text-ink">{a.value.name}</p>
                          )
                        ) : (
                          <p className="whitespace-pre-line break-words text-sm text-ink">{answerText(a.value as FormAnswer['value'])}</p>
                        )}
                      </div>
                    ))}
                    <button type="button" onClick={() => void remove(r.id)} disabled={busy === r.id} className="btn btn-ghost btn-sm gap-1.5 text-red-700">
                      <Trash2 className="h-4 w-4" aria-hidden="true" />Delete
                    </button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {data.total > data.responses.length ? <p className="text-xs text-muted">Showing the latest {data.responses.length}. Download Excel or CSV for all of them.</p> : null}
    </div>
  );
}

/**
 * Every form on a page with its answers, for the page's Insights (and the
 * dashboard's Responses link). The first form starts open.
 */
export function PageFormResponses({ forms }: { forms: { id: string; title: string }[] }) {
  const [shown, setShown] = useState<Set<string>>(() => new Set(forms.slice(0, 1).map((f) => f.id)));
  const toggle = (id: string) => setShown((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return (
    <section id="responses" className="scroll-mt-4 rounded-3xl bg-card p-4 sm:p-5">
      <h3 className="font-display text-base font-extrabold tracking-tight">Form responses</h3>
      <p className="mt-0.5 text-xs text-muted">What visitors sent through the forms on this page. Download Excel or CSV for a spreadsheet.</p>
      {!forms.length ? (
        <p className="mt-3 rounded-2xl bg-surface p-4 text-sm text-muted">This page has no form yet. Add a Form block to collect names, bookings or feedback, and the answers land here.</p>
      ) : (
        <ul className="mt-3 space-y-2">
          {forms.map((f) => {
            const open = shown.has(f.id);
            return (
              <li key={f.id} className="rounded-2xl ring-1 ring-line">
                <button type="button" onClick={() => toggle(f.id)} aria-expanded={open} className="flex w-full items-center gap-2 px-3.5 py-3 text-left">
                  <span className="min-w-0 flex-1 truncate text-sm font-bold text-ink">{f.title || 'Form'}</span>
                  <ChevronDown className={`h-4 w-4 text-muted transition ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
                </button>
                {open ? <div className="border-t border-line px-3.5 py-3"><LinkFormResponses blockId={f.id} /></div> : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { EmojiTextarea } from '@/components/Emoji';

export interface AdminReport {
  id: string;
  email: string;
  kind: string;
  subject: string;
  body: string;
  status: string;
  admin_note: string;
  attachments: string[];
  created_at: string;
  updated_at: string;
}

export interface ReportMessage {
  id: string;
  author: 'user' | 'support';
  body: string;
  created_at: string;
}

const STATUSES = ['open', 'triaged', 'resolved', 'closed'] as const;
const FILTERS = ['open', 'all', 'triaged', 'resolved', 'closed'] as const;

function fmt(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

/** Signed-URL thumbnail for a report attachment (private bucket; admins can read). */
function AdminAttachment({ path }: { path: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const sb = createClient();
        const { data, error } = await sb.storage.from('report-media').createSignedUrl(path, 3600);
        if (!alive) return;
        if (error || !data?.signedUrl) throw new Error('no url');
        setUrl(data.signedUrl);
      } catch {
        if (alive) setFailed(true);
      }
    })();
    return () => { alive = false; };
  }, [path]);
  if (failed) return null;
  if (!url) return <span className="h-20 w-20 animate-pulse rounded-xl bg-paper-dim" aria-hidden="true" />;
  return (
    <a href={url} target="_blank" rel="noreferrer" className="block">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={url} alt="Attachment" className="h-20 w-20 rounded-xl border border-line object-cover" />
    </a>
  );
}

/** Signed-URL thumbnail for a private report-media object. */
function Attachment({ path }: { path: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const sb = createClient();
        const { data, error } = await sb.storage.from('report-media').createSignedUrl(path, 3600);
        if (!alive) return;
        if (error || !data?.signedUrl) throw new Error(error?.message ?? 'no url');
        setUrl(data.signedUrl);
      } catch {
        if (alive) setFailed(true);
      }
    })();
    return () => { alive = false; };
  }, [path]);
  if (failed) {
    return (
      <span className="flex h-24 w-24 items-center justify-center rounded-xl border border-line bg-paper-dim text-[10px] font-bold text-faint">
        Unavailable
      </span>
    );
  }
  if (!url) {
    return <span className="h-24 w-24 animate-pulse rounded-xl bg-paper-dim" aria-hidden="true" />;
  }
  return (
    <a href={url} target="_blank" rel="noreferrer" className="block">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={url} alt="Ticket attachment" className="h-24 w-24 rounded-xl border border-line object-cover" />
    </a>
  );
}

function ReportCard({ report, thread }: { report: AdminReport; thread: ReportMessage[] }) {
  const router = useRouter();
  const [status, setStatus] = useState(report.status);
  const [note, setNote] = useState(report.admin_note ?? '');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const dirty = status !== report.status || note !== (report.admin_note ?? '');
  const [reply, setReply] = useState('');
  const [sending, setSending] = useState(false);
  const live = report.status === 'open' || report.status === 'triaged';
  // Waiting on you: the user spoke last (or nobody has answered yet).
  const waiting = live && (thread.length === 0 || thread[thread.length - 1].author === 'user');

  const sendReply = async () => {
    const body = reply.trim();
    if (!body) return;
    setSending(true);
    setErr(null);
    try {
      const sb = createClient();
      const { error } = await sb.from('report_messages').insert({ report_id: report.id, author: 'support', body });
      if (error) throw new Error(error.message);
      setReply('');
      router.refresh();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Could not send the reply.');
    } finally {
      setSending(false);
    }
  };

  const save = async () => {
    setSaving(true);
    setErr(null);
    try {
      const sb = createClient();
      const { error } = await sb
        .from('reports')
        .update({ status, admin_note: note, updated_at: new Date().toISOString() })
        .eq('id', report.id);
      if (error) throw new Error(error.message);
      router.refresh();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Save failed.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <article className="rounded-2xl border border-line bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="rounded-full border border-line bg-paper px-2.5 py-1 font-bold text-soft">
          {report.kind}
        </span>
        <span className="rounded-full border border-line bg-paper px-2.5 py-1 font-bold text-soft">
          {report.status}
        </span>
        {waiting ? (
          <span className="rounded-full bg-accent-soft px-2.5 py-1 font-bold text-accent-ink">needs your reply</span>
        ) : null}
        <span className="min-w-0 flex-1 truncate text-muted">{report.email || 'no email'}</span>
        <span className="text-muted">{fmt(report.created_at)}</span>
      </div>
      {report.subject ? (
        <h3 className="mt-2 font-display text-base font-extrabold">{report.subject}</h3>
      ) : null}
      <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed text-soft">{report.body}</p>
      {report.attachments?.length ? (
        <div className="mt-3 flex flex-wrap gap-2">
          {report.attachments.map((p) => (
            <AdminAttachment key={p} path={p} />
          ))}
        </div>
      ) : null}
      {thread.length ? (
        <div className="mt-4 grid gap-2">
          {thread.map((m) => (
            <div
              key={m.id}
              className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${
                m.author === 'support' ? 'ml-auto bg-ink text-bone' : 'bg-paper-dim text-soft'
              }`}
            >
              <p className="whitespace-pre-wrap">{m.body}</p>
              <p className={`mt-1 text-[10px] ${m.author === 'support' ? 'text-bone opacity-60' : 'text-faint'}`}>
                {m.author === 'support' ? 'You' : 'User'} · {fmt(m.created_at)}
              </p>
            </div>
          ))}
        </div>
      ) : null}
      {live ? (
        <div className="mt-4 grid gap-2 border-t border-line pt-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
          <div className="min-w-0">
            <EmojiTextarea
              value={reply}
              onChange={setReply}
              rows={3}
              placeholder="Reply to the user (they get a push and see it in the ticket)…"
              className="min-h-[84px] w-full rounded-xl border border-line bg-paper px-3 py-2 text-sm font-normal text-ink placeholder:text-faint"
            />
          </div>
          <button
            type="button"
            onClick={() => void sendReply()}
            disabled={sending || !reply.trim()}
            className="w-full rounded-full bg-accent px-5 py-2.5 text-sm font-bold text-ink transition disabled:cursor-default disabled:opacity-40 sm:w-auto"
          >
            {sending ? 'Sending…' : 'Reply'}
          </button>
        </div>
      ) : (
        <p className="mt-3 text-xs text-muted">Resolved or closed: the user can&apos;t answer. Reopen it to reply.</p>
      )}
      <div className="mt-4 grid gap-2 border-t border-line pt-4 sm:grid-cols-[minmax(0,1fr)_180px_auto] sm:items-end">
        <label className="grid min-w-0 gap-1 text-xs font-bold text-muted">
          Admin note (private)
          <EmojiTextarea
            value={note}
            onChange={setNote}
            rows={2}
            placeholder="Context, decision, follow-up…"
            className="w-full rounded-xl border border-line bg-paper px-3 py-2 text-sm font-normal text-ink placeholder:text-faint"
          />
        </label>
        <label className="grid gap-1 text-xs font-bold text-muted">
          Status
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="w-full rounded-xl border border-line bg-paper px-3 py-2 text-sm font-normal text-ink"
          >
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving || !dirty}
          className="rounded-full bg-ink px-4 py-2 text-sm font-bold text-bone transition disabled:cursor-default disabled:opacity-40"
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
      {err ? <p className="mt-2 text-xs font-bold text-red-600">{err}</p> : null}
    </article>
  );
}

/** Triage list with a status filter. Server-fetched, client-updated. */
export default function ReportInbox({ initial, threads = {} }: { initial: AdminReport[]; threads?: Record<string, ReportMessage[]> }) {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('open');
  const shown =
    filter === 'all' ? initial : initial.filter((r) => r.status === filter);

  return (
    <div className="mx-auto max-w-[1100px]">
      <div className="flex flex-wrap gap-1.5">
        {FILTERS.map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => setFilter(f)}
            className={`rounded-full border px-3 py-1.5 text-xs font-bold transition ${
              filter === f
                ? 'border-accent bg-accent-soft text-accent-ink'
                : 'border-line bg-paper text-muted hover:border-faint'
            }`}
          >
            {f}
            {f !== 'all'
              ? ` (${initial.filter((r) => r.status === f).length})`
              : ` (${initial.length})`}
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        <p className="mt-6 rounded-2xl border border-line bg-card p-6 text-center text-sm text-muted">
          Nothing here. The inbox is clear.
        </p>
      ) : (
        <div className="mt-3 grid gap-3">
          {shown.map((r) => (
            <ReportCard key={r.id} report={r} thread={threads[r.id] ?? []} />
          ))}
        </div>
      )}
    </div>
  );
}

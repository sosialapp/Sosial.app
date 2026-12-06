import ReportInbox, { type ReportMessage } from '@/components/ReportInbox';
import { createClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

/** Reports inbox: every user report, newest first (RLS: admins only). */
export default async function AdminReportsPage() {
  const sb = await createClient();
  const { data } = await sb
    .from('reports')
    .select('id, email, kind, subject, body, status, admin_note, attachments, created_at, updated_at')
    .order('created_at', { ascending: false })
    .limit(200);

  // The threads: every message after the ticket's first one, oldest first.
  const ids = (data ?? []).map((r) => r.id);
  const { data: msgs } = ids.length
    ? await sb
        .from('report_messages')
        .select('id, report_id, author, body, created_at')
        .in('report_id', ids)
        .order('created_at', { ascending: true })
        .limit(5000)
    : { data: [] };
  const threads: Record<string, ReportMessage[]> = {};
  for (const m of (msgs ?? []) as (ReportMessage & { report_id: string })[]) (threads[m.report_id] ??= []).push(m);

  return (
    <div>
      <p className="eyebrow">Owner console</p>
      <h1 className="mt-1 font-display text-2xl font-extrabold tracking-tight sm:text-3xl">Reports</h1>
      <p className="mt-1 text-sm text-muted">
        Bugs, ideas and billing help from users · {(data ?? []).length} shown
      </p>
      <div className="mt-4">
        <ReportInbox initial={data ?? []} threads={threads} />
      </div>
    </div>
  );
}

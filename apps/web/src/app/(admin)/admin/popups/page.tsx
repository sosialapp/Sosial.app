import PopupComposer from '@/components/PopupComposer';
import PopupEndButton from '@/components/PopupEndButton';
import { createClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

interface Row {
  id: string;
  title: string;
  starts_at: string;
  ends_at: string;
  media_kind: string | null;
  created_at: string;
}

function when(iso: string): string {
  return new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/** Dashboard popups: compose one, see what's live, end it early. */
export default async function AdminPopupsPage() {
  const sb = await createClient();
  const { data } = await sb
    .from('web_popups')
    .select('id,title,starts_at,ends_at,media_kind,created_at')
    .order('created_at', { ascending: false })
    .limit(12);
  const rows = (data ?? []) as Row[];
  const seen = await Promise.all(
    rows.map((r) =>
      sb
        .from('web_popup_seen')
        .select('popup_id', { count: 'exact', head: true })
        .eq('popup_id', r.id)
        .then((x) => x.count ?? 0),
    ),
  );
  const now = Date.now();

  return (
    <div className="mx-auto w-full max-w-6xl space-y-8 px-4 py-8">
      <div>
        <p className="eyebrow">Owner console</p>
        <h1 className="mt-1 font-display text-2xl font-extrabold tracking-tight">Dashboard popups</h1>
        <p className="mt-1 text-sm text-muted">
          A message (with an optional image or video and button) that every signed-in user sees once on the web dashboard while it is live.
        </p>
      </div>

      <PopupComposer />

      <section className="card p-5">
        <h2 className="font-display text-lg font-extrabold tracking-tight">Recent popups</h2>
        {rows.length === 0 ? (
          <p className="mt-2 text-sm text-muted">None yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-line-soft">
            {rows.map((r, i) => {
              const start = Date.parse(r.starts_at);
              const end = Date.parse(r.ends_at);
              const status = now < start ? 'Scheduled' : now < end ? 'Live' : 'Ended';
              return (
                <li key={r.id} className="flex flex-wrap items-center gap-3 py-3 text-sm">
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                      status === 'Live' ? 'bg-[#E3F4E6] text-[#346538]' : status === 'Scheduled' ? 'bg-accent-soft text-ink' : 'bg-surface text-muted'
                    }`}
                  >
                    {status}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-bold">{r.title}</span>
                  <span className="text-xs text-muted">
                    {when(r.starts_at)} → {when(r.ends_at)}
                    {r.media_kind ? ` · ${r.media_kind}` : ''}
                  </span>
                  <span className="text-xs font-bold text-soft">Seen by {seen[i]}</span>
                  {status !== 'Ended' ? <PopupEndButton id={r.id} scheduled={status === 'Scheduled'} /> : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

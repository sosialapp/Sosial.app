'use client';

import { useState } from 'react';
import { providerLabel, reportTiles, safeUrl, weekLabel, type ZapReportRow } from '@/lib/zap/report';

/** The Report tab: the latest weekly report open, older weeks one click away. */
export default function ZapReport({ reports }: { reports: ZapReportRow[] }) {
  const [openId, setOpenId] = useState(reports[0]?.id ?? '');
  if (!reports.length) {
    return (
      <section className="mt-5 rounded-3xl border border-line bg-card p-5 text-sm">
        <p className="font-bold">Your first weekly report is on its way.</p>
        <p className="mt-1 text-muted">
          Every Monday Zap sums up last week: what it did, deals, clicks, views and followers, what worked and what it will change. You get it here, as a push and by
          email.
        </p>
      </section>
    );
  }
  const open = reports.find((r) => r.id === openId) ?? reports[0];
  return (
    <section className="mt-5 space-y-4">
      {reports.length > 1 ? (
        <div className="flex flex-wrap gap-2" aria-label="Weeks">
          {reports.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => setOpenId(r.id)}
              aria-pressed={r.id === open.id}
              className={`rounded-full px-3 py-1.5 text-xs font-bold ${r.id === open.id ? 'bg-ink text-paper' : 'bg-paper text-soft hover:text-ink'}`}
            >
              {weekLabel(r.week_start)}
            </button>
          ))}
        </div>
      ) : null}
      <Report r={open} />
    </section>
  );
}

function Report({ r }: { r: ZapReportRow }) {
  const review = r.review ?? {};
  const stats = r.stats ?? {};
  const list = (v: unknown) => (Array.isArray(v) ? (v.filter((x) => typeof x === 'string' && x.trim()) as string[]) : []);
  const worked = list(review.worked);
  const watch = list(review.watch);
  const next = list(review.next_week);
  const more = list(review.focus?.more);
  const less = list(review.focus?.less);
  const top = Array.isArray(stats.top) ? stats.top : [];
  const networks = Array.isArray(stats.networks) ? stats.networks : [];
  const youtube = Array.isArray(stats.youtube) ? stats.youtube : [];
  const formats = Array.isArray(stats.formats) ? stats.formats : [];
  const waiting = Number(stats.zap?.waiting_now) || 0;

  return (
    <article className="space-y-4">
      <div className="rounded-3xl border border-line bg-card p-5">
        <p className="text-xs font-bold uppercase tracking-wider text-[#B07D00]">Week of {weekLabel(r.week_start)}</p>
        <h2 className="mt-1 font-display text-xl font-extrabold tracking-tight">{String(review.headline ?? 'Your weekly report')}</h2>
        {waiting > 0 ? <p className="mt-2 text-sm font-semibold text-[#8A5A00]">{waiting} {waiting === 1 ? 'thing is' : 'things are'} waiting for your OK in Activity.</p> : null}
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {reportTiles(stats).map((t) => (
            <div key={t.label} className="rounded-2xl bg-paper px-3 py-2.5">
              <p className="text-xs font-semibold text-muted">{t.label}</p>
              <p className="text-lg font-extrabold">{t.value}</p>
              {t.note ? <p className="text-[11px] text-soft">{t.note}</p> : null}
            </div>
          ))}
        </div>
      </div>

      {worked.length || watch.length || next.length ? (
        <div className="grid gap-3 sm:grid-cols-3">
          <Points title="What worked" items={worked} />
          <Points title="Keep an eye on" items={watch} />
          <Points title="Next week" items={next} />
        </div>
      ) : null}

      {more.length || less.length ? (
        <div className="rounded-3xl border border-line bg-card p-5 text-sm">
          <h3 className="font-extrabold">What Zap takes into next week's posts</h3>
          <div className="mt-2 flex flex-wrap gap-2">
            {more.map((m) => (
              <span key={`m-${m}`} className="rounded-full bg-[#E3F4EA] px-3 py-1 text-xs font-bold text-[#1F6B43]">
                More: {m}
              </span>
            ))}
            {less.map((l) => (
              <span key={`l-${l}`} className="rounded-full bg-[#FBE9E7] px-3 py-1 text-xs font-bold text-[#9F2F2D]">
                Less: {l}
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {top.length ? (
        <div className="rounded-3xl border border-line bg-card p-5">
          <h3 className="text-sm font-extrabold">Best posts of the week</h3>
          <ol className="mt-3 space-y-2">
            {top.map((p: any, i: number) => {
              const url = safeUrl(p.url);
              return (
                <li key={i} className="rounded-2xl bg-paper px-4 py-3 text-sm">
                  <p className="line-clamp-2">{String(p.text ?? '') || '(no text)'}</p>
                  <p className="mt-1 text-xs text-muted">
                    {providerLabel(String(p.provider ?? ''))} · {p.format} · {Number(p.views || 0).toLocaleString()} views · {Number(p.engagement || 0).toLocaleString()} likes,
                    comments and shares
                    {url ? (
                      <>
                        {' · '}
                        <a href={url} target="_blank" rel="noopener noreferrer" className="font-bold underline">
                          Open
                        </a>
                      </>
                    ) : null}
                  </p>
                </li>
              );
            })}
          </ol>
        </div>
      ) : null}

      {networks.length || formats.length ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {networks.length ? (
            <Table
              title="By network this week"
              head={['Network', 'Posts', 'Views', 'Likes etc.']}
              rows={networks.map((n: any) => [providerLabel(String(n.provider)), n.posts, n.views, n.engagement])}
            />
          ) : null}
          {formats.length ? (
            <Table
              title="By format, last 4 weeks (per post)"
              head={['Format', 'Posts', 'Views', 'Likes etc.']}
              rows={formats.map((f: any) => [String(f.format), f.posts, f.avg_views, f.avg_engagement])}
            />
          ) : null}
        </div>
      ) : null}

      {youtube.length ? (
        <div>
          <Table
            title="YouTube this week"
            head={['Channel', 'Subscribers', 'Videos', 'Views', 'Likes', 'Comments']}
            rows={youtube.map((y: any) => [String(y.name), y.subscribers ?? '-', y.videos, y.views, y.likes, y.comments])}
          />
          <p className="mt-2 px-1 text-xs text-muted">Each channel on its own, exactly as YouTube counts it. Not part of the numbers above.</p>
        </div>
      ) : null}

      <p className="text-xs text-muted">
        Time saved is an estimate: about 2 minutes a reply, 3 a message, 20 a post and 10 a rule. Deals are conversations you marked as a deal in Activity, paid
        shop orders and form sign-ups on your link page. Views and likes are from every post of yours, not only Zap's{youtube.length ? ', without YouTube' : ''}.
      </p>
    </article>
  );
}

function Points({ title, items }: { title: string; items: string[] }) {
  return (
    <div className="rounded-3xl border border-line bg-card p-5">
      <h3 className="text-sm font-extrabold">{title}</h3>
      {items.length ? (
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-soft">
          {items.map((i) => (
            <li key={i}>{i}</li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-sm text-muted">Nothing this week.</p>
      )}
    </div>
  );
}

function Table({ title, head, rows }: { title: string; head: string[]; rows: (string | number)[][] }) {
  return (
    <div className="rounded-3xl border border-line bg-card p-5">
      <h3 className="text-sm font-extrabold">{title}</h3>
      <table className="mt-2 w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-muted">
            {head.map((h) => (
              <th key={h} className="py-1 font-semibold">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-line">
              {r.map((c, j) => (
                <td key={j} className={`py-1.5 ${j === 0 ? 'font-semibold' : ''}`}>
                  {typeof c === 'number' ? c.toLocaleString() : c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

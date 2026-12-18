import Link from 'next/link';
import { planList, previewCta, summarize, type PreviewItem } from '@/lib/zap/preview';
import { providerLabel } from '@/lib/zap/report';

const INTENT: Record<string, { label: string; tone: string }> = {
  buying: { label: 'Wants to buy', tone: 'bg-[#E3F4EA] text-[#1F6B43]' },
  booking: { label: 'Wants to book', tone: 'bg-[#E3F4EA] text-[#1F6B43]' },
  complaint: { label: 'Complaint', tone: 'bg-[#FBE9E7] text-[#9F2F2D]' },
  question: { label: 'Question', tone: 'bg-paper text-soft' },
  support: { label: 'Needs help', tone: 'bg-paper text-soft' },
  praise: { label: 'Praise', tone: 'bg-paper text-soft' },
  other: { label: 'Other', tone: 'bg-paper text-soft' },
};

const ago = (iso: string, now: number) => {
  const h = Math.max(0, Math.round((now - Date.parse(iso)) / 3_600_000));
  return h < 1 ? 'just now' : h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
};

/**
 * What Zap would have handled, for a workspace whose plan doesn't include it
 * (p304). Zap only sorted these messages; it drafted and sent nothing.
 */
export default function ZapPreview({
  items,
  plans,
  cap,
  used,
  trialEligible,
}: {
  items: PreviewItem[];
  plans: string[];
  cap: number;
  used: number;
  trialEligible: boolean;
}) {
  const s = summarize(items);
  const cta = previewCta(plans, trialEligible);
  const now = Date.now();
  return (
    <main className="mx-auto max-w-3xl py-10">
      <p className="text-xs font-bold uppercase tracking-wider text-[#B07D00]">Preview</p>
      <h1 className="font-display text-2xl font-extrabold tracking-tight">Zap, your AI social media manager</h1>
      <p className="mt-2 text-sm text-muted">
        Zap answers comments and messages in your own voice, helps people who want to buy or book take the next step, and plans your posts. Here is what it
        would have handled for you lately. It only looked: nothing was drafted or sent.
      </p>

      {s.total === 0 ? (
        <section className="mt-5 rounded-3xl border border-line bg-card p-5 text-sm">
          <p className="font-bold">Nothing yet.</p>
          <p className="mt-1 text-muted">When comments and messages come in on your connected accounts, Zap sorts them here: who wants to buy, who has a question, who is unhappy.</p>
        </section>
      ) : (
        <>
          <section className="mt-5 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[
              ['Zap would have answered', s.answerable],
              ['Want to buy or book', s.sales],
              ['Questions', s.questions],
              ['Complaints', s.complaints],
            ].map(([label, value]) => (
              <div key={String(label)} className="rounded-2xl border border-line bg-card px-4 py-3">
                <p className="text-xs font-semibold text-muted">{label}</p>
                <p className="text-2xl font-extrabold">{Number(value).toLocaleString()}</p>
              </div>
            ))}
          </section>
          {s.highlights.length ? (
            <section className="mt-4 rounded-3xl border border-line bg-card p-5">
              <h2 className="text-sm font-extrabold">Messages Zap would have taken care of</h2>
              <ul className="mt-3 space-y-2">
                {s.highlights.map((i) => {
                  const tag = INTENT[i.intent ?? 'other'] ?? INTENT.other;
                  return (
                    <li key={i.id} className="rounded-2xl bg-paper px-4 py-3 text-sm">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                        <span className={`rounded-full px-2 py-0.5 font-bold ${tag.tone}`}>{tag.label}</span>
                        <span>
                          {i.target_kind === 'message' ? 'Message' : 'Comment'} from {i.author_name || 'someone'}
                          {i.provider ? ` on ${providerLabel(i.provider)}` : ''} · {ago(i.created_at, now)}
                        </span>
                      </div>
                      <p className="mt-1 line-clamp-2">{i.preview}</p>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
        </>
      )}

      <section className="mt-4 rounded-3xl border border-line bg-card p-5 text-sm">
        <p className="font-bold">Zap is part of {planList(plans)}.</p>
        <p className="mt-1 text-muted">
          With it, Zap drafts each reply and you approve with one tap, or lets it answer alone on the accounts you choose. Every Monday you get a report of what
          it did and what it closed.
        </p>
        {cta ? (
          <Link href={cta.href} className="btn btn-primary btn-sm mt-3 inline-flex">
            {cta.label}
          </Link>
        ) : (
          <p className="mt-2 text-xs text-muted">Zap is in early access. We will let you know when it opens for your plan.</p>
        )}
        <p className="mt-3 text-[11px] text-muted">
          The preview sorts up to {cap} comments and messages a month ({Math.min(used, cap)} so far this month), from the last 30 days shown here.
        </p>
      </section>
    </main>
  );
}

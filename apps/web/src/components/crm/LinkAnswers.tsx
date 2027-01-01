'use client';

/** What this person filled in on the link page (p380), newest first. */

import { useEffect, useState } from 'react';
import { when } from '@/components/community/parts';
import { agoText } from '@/lib/crm';
import { answerText, type FormAnswer } from '@/lib/linkForms';
import { createClient } from '@/lib/supabase/client';

interface Filled {
  id: string;
  block_id: string;
  created_at: string;
  answers: FormAnswer[];
}

export default function LinkAnswers({ cardId, stamp }: {
  cardId: string;
  /** Changes when something new came in. */
  stamp: string | null;
}) {
  const [rows, setRows] = useState<Filled[]>([]);
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [all, setAll] = useState(false);
  useEffect(() => {
    if (!stamp) return;
    let live = true;
    void (async () => {
      const sb = createClient();
      const { data } = await sb.from('link_form_responses').select('id,block_id,created_at,answers').eq('card_id', cardId).order('created_at', { ascending: false }).limit(20);
      const got = (data ?? []) as unknown as Filled[];
      if (!live) return;
      setRows(got);
      if (!got.length) return;
      const { data: forms } = await sb.from('link_blocks').select('id,title').in('id', [...new Set(got.map((r) => r.block_id))]);
      if (live) setTitles(Object.fromEntries((forms ?? []).map((f) => [f.id as string, (f.title as string) ?? ''])));
    })();
    return () => {
      live = false;
    };
  }, [cardId, stamp]);
  if (!rows.length) return null;
  return (
    <section>
      <p className="text-[11px] font-bold uppercase tracking-wide text-faint">From your form</p>
      <ul className="mt-2 space-y-2">
        {(all ? rows : rows.slice(0, 1)).map((r) => (
          <li key={r.id} className="rounded-2xl bg-surface px-3 py-2.5">
            <p className="flex items-baseline gap-2 text-xs text-muted">
              <span className="min-w-0 flex-1 truncate font-bold text-soft">{titles[r.block_id]?.trim() || 'Form'}</span>
              <span className="shrink-0" title={new Date(r.created_at).toLocaleString()} suppressHydrationWarning>{agoText(when(r.created_at))}</span>
            </p>
            <dl className="mt-1.5 space-y-1.5">
              {r.answers.map((a) => (
                <div key={a.id}>
                  <dt className="text-[11px] text-muted">{a.label}</dt>
                  <dd className="text-sm leading-snug whitespace-pre-wrap break-words text-ink">{answerText(a.value)}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
      {rows.length > 1 && !all ? <button type="button" onClick={() => setAll(true)} className="mt-2 rounded-full border border-line px-2.5 py-1 text-xs font-bold text-soft transition hover:border-ink hover:text-ink">Show {rows.length - 1} older</button> : null}
    </section>
  );
}

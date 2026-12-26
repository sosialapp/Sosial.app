'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { FileText, Search, type Home } from '@/components/icons';
import { useLocale, useT } from '@/lib/i18n/client';
import { navMessages } from '@/lib/i18n/nav';
import { createClient } from '@/lib/supabase/client';

type Entry = { href: string; label: string; icon: typeof Home; note?: string };
type Hit = { id: string; title: string | null; body: string | null; status: string; scheduled_at: string | null; sent_at: string | null };

/** Ctrl K: type to jump to a page or open a post. Arrow keys and Enter work throughout. */
export default function QuickFind({ workspaceId, links, onClose }: { workspaceId: string; links: Entry[]; onClose: () => void }) {
  const t = useT(navMessages);
  const locale = useLocale();
  const router = useRouter();
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Hit[]>([]);
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const term = q.trim();

  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    input.current?.focus();
    return () => back?.focus?.();
  }, []);

  useEffect(() => {
    if (term.length < 2) {
      setHits([]);
      return;
    }
    let live = true;
    const timer = setTimeout(async () => {
      const { data } = await createClient()
        .from('posts')
        .select('id, title, body, status, scheduled_at, sent_at')
        .eq('workspace_id', workspaceId)
        .ilike('body', `%${term.replace(/[\\%_]/g, '\\$&')}%`)
        .order('created_at', { ascending: false })
        .limit(6);
      if (live) setHits((data ?? []) as Hit[]);
    }, 180);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [term, workspaceId]);

  const pages = useMemo(() => {
    const low = term.toLocaleLowerCase(locale);
    return low ? links.filter((l) => l.label.toLocaleLowerCase(locale).includes(low)) : links;
  }, [links, term, locale]);
  const posts = useMemo<Entry[]>(
    () =>
      hits.map((h) => {
        const when = h.sent_at ?? h.scheduled_at;
        const d = when ? new Date(when) : null;
        const day = d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : null;
        return {
          href: day && h.status !== 'draft' ? `/calendar-day?d=${day}` : `/post?edit=${h.id}`,
          label: (h.body || h.title || '').replace(/\s+/g, ' ').slice(0, 90),
          icon: FileText,
          note: d ? d.toLocaleDateString(locale, { day: 'numeric', month: 'short' }) : undefined,
        };
      }),
    [hits, locale],
  );
  const all = [...pages, ...posts];
  const cur = Math.min(at, Math.max(0, all.length - 1));

  useEffect(() => setAt(0), [term]);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [cur]);

  const open = (e: Entry) => {
    onClose();
    router.push(e.href);
  };

  const option = (e: Entry, i: number) => (
    <button
      key={`${e.href}-${i}`}
      id={`qf-${i}`}
      type="button"
      role="option"
      aria-selected={i === cur}
      tabIndex={-1}
      onMouseMove={() => setAt(i)}
      onClick={() => open(e)}
      className="menu-row w-full text-left"
    >
      <e.icon className="h-[18px] w-[18px] shrink-0 text-muted" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">{e.label}</span>
      {e.note ? <span className="shrink-0 text-xs text-muted">{e.note}</span> : null}
    </button>
  );

  return (
    <div className="fixed inset-0 z-[70] flex items-start justify-center bg-black/30 px-4 pt-[12vh]" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('search')}
        className="menu flex max-h-[min(30rem,76vh)] w-full max-w-lg flex-col overflow-hidden !p-0"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
          else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            if (all.length) setAt((cur + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length);
          } else if (e.key === 'Enter' && !e.nativeEvent.isComposing && all[cur]) {
            e.preventDefault();
            open(all[cur]);
          } else if (e.key === 'Tab') e.preventDefault();
        }}
      >
        <div className="flex h-14 shrink-0 items-center gap-3 px-4">
          <Search className="h-[18px] w-[18px] shrink-0 text-muted" aria-hidden="true" />
          <input
            ref={input}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            role="combobox"
            aria-expanded="true"
            aria-controls="qf-list"
            aria-activedescendant={all.length ? `qf-${cur}` : undefined}
            aria-label={t('cmdPh')}
            placeholder={t('cmdPh')}
            className="min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-muted"
          />
        </div>
        <div ref={list} id="qf-list" role="listbox" aria-label={t('search')} className="min-h-0 overflow-y-auto px-1.5 pb-1.5">
          {pages.map(option)}
          {posts.length ? <p className="px-3 pt-3 pb-1 text-xs text-muted">{t('cmdPosts')}</p> : null}
          {posts.map((e, i) => option(e, pages.length + i))}
          {all.length ? null : <p className="px-3 py-6 text-center text-sm text-muted">{t('cmdNone')}</p>}
        </div>
      </div>
    </div>
  );
}

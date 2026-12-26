'use client';

import { ChevronLeft, ChevronRight } from '@/components/icons';
import { useT } from '@/lib/i18n/client';
import { fill } from '@/lib/i18n/locales';
import { navMessages } from '@/lib/i18n/nav';

/** The one pager: where you are in the list, and a step either way. Hidden when it all fits. */
export default function Pager({
  page,
  pageSize,
  total,
  onPage,
  className = '',
}: {
  /** 1-based. */
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
  className?: string;
}) {
  const t = useT(navMessages);
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  const from = (page - 1) * pageSize + 1;
  const step = 'grid h-9 w-9 place-items-center rounded-[10px] text-soft transition-colors hover:bg-surface disabled:pointer-events-none disabled:opacity-30';
  return (
    <nav aria-label={t('pages')} className={`flex items-center justify-end gap-1 text-[13px] text-muted ${className}`}>
      <span className="mr-2 tabular-nums">{fill(t('range'), { from, to: Math.min(total, page * pageSize), n: total })}</span>
      <button type="button" className={step} disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label={t('prev')}>
        <ChevronLeft className="h-4 w-4" aria-hidden="true" />
      </button>
      <button type="button" className={step} disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label={t('next')}>
        <ChevronRight className="h-4 w-4" aria-hidden="true" />
      </button>
    </nav>
  );
}

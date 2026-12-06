'use client';

import Link from 'next/link';
import type { BankUsed } from '@/lib/contentBank';
import { useMessages } from '@/lib/i18n/client';

/**
 * "Used from your content bank: Shipping · Brand profile". Shown under an AI
 * result so the user can see where a fact or the voice came from. Each chip
 * opens the content bank. Renders nothing when the bank wasn't used.
 */
export default function BankUsedChips({ used, className = '' }: { used: BankUsed[]; className?: string }) {
  const t = useMessages();
  if (!used.length) return null;
  return (
    <div className={`flex flex-wrap items-center gap-1.5 text-xs ${className}`}>
      <span className="font-semibold text-faint">{t('bankUsedLabel')}</span>
      {used.map((u) => (
        <Link
          key={u.id}
          href={`/post-bank#item-${u.id}`}
          className="max-w-[14rem] truncate rounded-full border border-line-soft bg-surface px-2 py-0.5 font-semibold text-soft transition hover:text-ink"
          title={u.title}
        >
          {u.kind === 'brand' ? t('bankBrandProfile') : u.title || t('bankUntitled')}
        </Link>
      ))}
    </div>
  );
}

'use client';

import { BrandIcon, type BrandProvider } from '@/components/BrandIcon';
import { useT } from '@/lib/i18n/client';
import { channelTextMessages } from '@/lib/i18n/channelTexts';
import { fill } from '@/lib/i18n/locales';
import { providerMeta } from '@/lib/providers';
import { hasOwnText, savedTexts, type ChannelTexts } from '@/lib/channelTexts';
import type { ConnectedChannel, PostWithTargets } from '@/lib/types';

/** The network, plus the account when the post goes to two on the same one. */
function nameOf(c: ConnectedChannel, all: ConnectedChannel[]): string {
  const label = providerMeta(c.provider).label;
  if (all.filter((x) => x.provider === c.provider).length < 2) return label;
  const who = c.handle ? `@${String(c.handle).replace(/^@+/, '')}` : c.display_name;
  return who ? `${label} ${who}` : label;
}

/** Create: which text the box below edits, the shared one or one network's. */
export function ChannelTextTabs({
  channels,
  texts,
  shared,
  active,
  onPick,
  onReset,
}: {
  channels: ConnectedChannel[];
  texts: ChannelTexts;
  shared: string;
  /** Channel id, or null for the shared text. */
  active: string | null;
  onPick: (id: string | null) => void;
  onReset: (id: string) => void;
}) {
  const t = useT(channelTextMessages);
  const own = (id: string) => hasOwnText(texts, id, shared);
  const current = channels.find((c) => c.id === active);
  const pill = (on: boolean) =>
    `inline-flex h-8 max-w-full items-center gap-1.5 rounded-full border px-3 text-xs font-bold transition ${
      on ? 'border-ink bg-paper text-ink' : 'border-line bg-paper text-muted hover:text-ink'
    }`;
  return (
    <div className="mb-2">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('open')}>
        <button type="button" className={pill(!current)} aria-pressed={!current} onClick={() => onPick(null)}>
          {channels.some((c) => own(c.id)) ? t('others') : t('all')}
        </button>
        {channels.map((c) => (
          <button key={c.id} type="button" className={pill(c.id === active)} aria-pressed={c.id === active} onClick={() => onPick(c.id)}>
            <BrandIcon provider={c.provider as BrandProvider} className="h-3.5 w-3.5 shrink-0" badge={false} />
            <span className="truncate">{nameOf(c, channels)}</span>
            {own(c.id) ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" role="img" aria-label={t('own')} title={t('own')} /> : null}
          </button>
        ))}
      </div>
      {current ? (
        <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-xs text-muted">
          {own(current.id) ? fill(t('only'), { n: nameOf(current, channels) }) : t('follows')}
          {own(current.id) ? (
            <button type="button" onClick={() => onReset(current.id)} className="rounded-full font-bold text-ink hover:underline">
              {t('reset')}
            </button>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}

/**
 * A saved post's own texts under the shared one, so whoever checks or approves
 * it reads everything that goes out. Threads have one text per part instead.
 */
export function OwnTexts({ post, open = false }: { post: PostWithTargets; open?: boolean }) {
  const t = useT(channelTextMessages);
  if (post.chain_id) return null;
  const texts = savedTexts(post.post_targets, post.body);
  const rows = (post.post_targets ?? []).filter((tg) => texts[tg.channel_id]);
  if (!rows.length) return null;
  return (
    <details open={open} className="rounded-2xl border border-line px-3 py-2 text-xs">
      <summary className="cursor-pointer font-bold text-soft">
        {t('own')}: {Array.from(new Set(rows.map((r) => providerMeta(r.provider).label))).join(', ')}
      </summary>
      <ul className="mt-2 space-y-2">
        {rows.map((r) => (
          <li key={r.channel_id} className="flex gap-2">
            <BrandIcon provider={r.provider as BrandProvider} className="mt-0.5 h-3.5 w-3.5 shrink-0" badge={false} />
            <span className="min-w-0 whitespace-pre-wrap break-words text-ink">{texts[r.channel_id].trim()}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

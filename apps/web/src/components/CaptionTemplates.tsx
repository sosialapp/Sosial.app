'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { Check, Copy, Plus, Trash2 } from 'lucide-react';
import { CAPTION_CATEGORIES, readyCaptions, type CaptionCategory } from '@/content/captionTemplates';
import { captionTemplateMessages } from '@/lib/i18n/captionTemplates';
import { useLocale, useMessages, useT } from '@/lib/i18n/client';
import { fill } from '@/lib/i18n/locales';

export interface OwnCaption {
  id: string;
  name: string;
  title: string;
  body: string;
  origin?: 'web' | 'mobile';
}

/** The caption library: ready-made captions by occasion, plus the team's own. */
export default function CaptionTemplates({
  own,
  onUse,
  onDelete,
  onSaveAsIdea,
  form,
}: {
  own: OwnCaption[];
  onUse: (t: { title: string; body: string }) => void;
  onDelete: (id: string) => void;
  /** Designs saved on a phone have no caption: they can only become an idea. */
  onSaveAsIdea: (t: OwnCaption) => void;
  /** The "save your own" form, shown under the button. */
  form: ReactNode;
}) {
  const t = useT(captionTemplateMessages);
  const tr = useMessages();
  const locale = useLocale();
  const ready = useMemo(() => readyCaptions(locale), [locale]);
  const [cat, setCat] = useState<'all' | 'mine' | CaptionCategory>('all');
  const [adding, setAdding] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  const mine = cat === 'all' || cat === 'mine' ? own : [];
  const stock = cat === 'mine' ? [] : ready.filter((r) => cat === 'all' || r.cat === cat);

  const copy = async (id: string, body: string) => {
    try {
      await navigator.clipboard.writeText(body);
      setCopied(id);
      window.setTimeout(() => setCopied((c) => (c === id ? null : c)), 1500);
    } catch {
      /* clipboard blocked: Use still works */
    }
  };

  return (
    <div>
      <div className="flex flex-wrap items-center gap-1.5">
        {(['all', ...(own.length ? (['mine'] as const) : []), ...CAPTION_CATEGORIES] as const).map((c) => (
          <button
            key={c}
            type="button"
            aria-pressed={cat === c}
            onClick={() => setCat(c)}
            className={`rounded-full px-3.5 py-1.5 text-[13px] font-semibold transition ${cat === c ? 'bg-ink text-paper' : 'bg-surface text-soft hover:text-ink'}`}
          >
            {t(c)}
          </button>
        ))}
        <button type="button" className="btn btn-ghost btn-sm sm:ml-auto" aria-expanded={adding} onClick={() => setAdding((v) => !v)}>
          <Plus className={`h-4 w-4 transition-transform ${adding ? 'rotate-45' : ''}`} aria-hidden="true" />
          {t('add')}
        </button>
      </div>
      {adding ? <div className="mt-3">{form}</div> : null}
      <p className="mt-3 text-[13px] text-muted">{t('hint')}</p>

      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {mine.map((m) => {
          const design = m.origin === 'mobile' && !m.body;
          return (
            <Tile key={m.id} name={m.name} body={design ? tr('hubSavedMobile') : m.body || m.title} tag={m.origin === 'mobile' ? tr('hubFromMobile') : t('mine')}>
              <button type="button" className="btn btn-bolt btn-sm" onClick={() => (design ? onSaveAsIdea(m) : onUse(m))}>
                {design ? tr('hubSaveAsIdea') : tr('hubUse')}
              </button>
              <button type="button" className="icon-btn ml-auto" aria-label={fill('{a}: {b}', { a: tr('deleteLbl'), b: m.name })} onClick={() => onDelete(m.id)}>
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              </button>
            </Tile>
          );
        })}
        {stock.map((s) => (
          <Tile key={s.id} name={s.name} body={s.body} tag={cat === 'all' ? t(s.cat) : undefined}>
            <button type="button" className="btn btn-bolt btn-sm" onClick={() => onUse(s)}>
              {tr('hubUse')}
            </button>
            <button type="button" className="icon-btn ml-auto" aria-label={`${copied === s.id ? t('copied') : t('copy')}: ${s.name}`} title={copied === s.id ? t('copied') : t('copy')} onClick={() => void copy(s.id, s.body)}>
              {copied === s.id ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
            </button>
          </Tile>
        ))}
      </div>
    </div>
  );
}

function Tile({ name, body, tag, children }: { name: string; body: string; tag?: string; children: ReactNode }) {
  return (
    <article className="flex flex-col rounded-2xl border border-line bg-card p-4">
      <div className="flex items-baseline gap-2">
        <h3 className="min-w-0 flex-1 truncate text-sm font-bold text-ink">{name}</h3>
        {tag ? <span className="shrink-0 text-xs text-muted">{tag}</span> : null}
      </div>
      <p className="mt-2 line-clamp-5 whitespace-pre-line text-[13px] leading-relaxed text-soft">{body}</p>
      <div className="mt-auto flex items-center gap-2 pt-3">{children}</div>
    </article>
  );
}

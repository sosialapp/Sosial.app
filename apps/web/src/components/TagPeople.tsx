'use client';

import { useId, useMemo, useState, type KeyboardEvent } from 'react';
import { useMessages } from '@/lib/i18n/client';
import { providerMeta } from '@/lib/providers';
import { MAX_TAGS, parseTagInput, planMentions, type PlannedTag, type TagKind } from '@/lib/mentions';

interface TagChannel {
  id: string;
  provider: string;
  instance_url?: string | null;
}

const KIND_KEY: Record<TagKind, string> = {
  photo: 'tagKindPhoto',
  link: 'tagKindLink',
  org: 'tagKindOrg',
  plain: 'tagKindPlain',
  skip: 'tagKindSkip',
};

const KIND_CLASS: Record<TagKind, string> = {
  photo: 'bg-accent-soft text-accent-ink',
  link: 'bg-accent-soft text-accent-ink',
  org: 'bg-accent-soft/60 text-accent-ink',
  plain: 'bg-surface text-muted',
  skip: 'bg-surface text-faint line-through',
};

/** How a planned tag reads in the post on that network. */
function shown(t: PlannedTag): string {
  if (t.kind === 'skip' || t.kind === 'photo' || !t.text) return t.handle.includes('@') ? t.handle : `@${t.handle}`;
  return t.text.replace(/^\\/, '');
}

/**
 * Tag people: one list of handles for the post, previewed per selected
 * channel (photo tag, working mention, company-page mention, plain text or
 * unused). The worker applies the same rules (lib/mentions.ts).
 */
export default function TagPeople({
  value,
  onChange,
  channels,
}: {
  value: string[];
  onChange: (next: string[]) => void;
  channels: TagChannel[];
}) {
  const t = useMessages();
  const inputId = useId();
  const [draft, setDraft] = useState('');
  const [open, setOpen] = useState(value.length > 0);

  function commit(text: string) {
    const next = parseTagInput([...value, ...text.split(/[\s,;]+/)].join(' ')).slice(0, MAX_TAGS);
    if (next.length !== value.length || next.some((h, i) => h !== value[i])) onChange(next);
    setDraft('');
  }

  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter' || e.key === ',' || e.key === ' ') {
      if (!draft.trim()) {
        if (e.key === 'Enter') e.preventDefault();
        return;
      }
      e.preventDefault();
      commit(draft);
    } else if (e.key === 'Backspace' && !draft && value.length) {
      onChange(value.slice(0, -1));
    }
  }

  const rows = useMemo(() => {
    const tags = value.map((handle) => ({ handle }));
    const seen = new Set<string>();
    const out: { provider: string; tags: PlannedTag[]; behaviour: string }[] = [];
    for (const c of channels) {
      if (seen.has(c.provider)) continue;
      seen.add(c.provider);
      const plan = planMentions(c.provider, tags, { instanceHost: c.instance_url ?? null });
      out.push({ provider: c.provider, tags: plan.tags, behaviour: plan.behaviour });
    }
    return out;
  }, [value, channels]);

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="mt-3 inline-flex h-8 items-center gap-1.5 rounded-full border border-line px-3 text-xs font-medium text-muted transition hover:bg-surface hover:text-ink"
      >
        <span aria-hidden="true" className="text-sm leading-none">@</span>
        {t('tagTitle')}
      </button>
    );
  }

  const full = value.length >= MAX_TAGS;
  return (
    <div className="mt-3 rounded-2xl border border-line px-3 py-3 sm:px-4">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={inputId} className="text-xs font-medium text-muted">
          {t('tagTitle')}
        </label>
        {value.length ? (
          <button
            type="button"
            onClick={() => onChange([])}
            className="text-xs font-medium text-muted transition hover:text-ink"
          >
            {t('cpClear')}
          </button>
        ) : null}
      </div>
      <div className="field mt-2 flex min-h-9 flex-wrap items-center gap-1.5 !py-1.5">
        {value.map((h) => (
          <span key={h} className="inline-flex items-center gap-1 rounded-full bg-surface px-2 py-0.5 text-xs text-ink">
            {h.includes('@') || h.startsWith('urn:') ? h : `@${h}`}
            <button
              type="button"
              onClick={() => onChange(value.filter((x) => x !== h))}
              aria-label={t('tagRemove').replace('{h}', h)}
              className="text-muted transition hover:text-ink"
            >
              ×
            </button>
          </span>
        ))}
        <input
          id={inputId}
          value={draft}
          onChange={(e) => {
            const v = e.target.value;
            // Pasted lists commit at once; a trailing separator commits what came before.
            if (/[\s,;]/.test(v) && v.trim()) commit(v);
            else setDraft(v);
          }}
          onKeyDown={onKey}
          onBlur={() => draft.trim() && commit(draft)}
          disabled={full}
          placeholder={value.length ? '' : t('tagPh')}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          className="min-w-32 flex-1 bg-transparent text-sm outline-none placeholder:text-faint"
        />
      </div>
      {value.length && rows.length ? (
        <div className="mt-3 grid gap-2" aria-live="polite">
          {rows.map((r) => (
            <div key={r.provider} className="grid grid-cols-[88px_minmax(0,1fr)] items-start gap-x-3">
              <span className="pt-0.5 text-xs font-medium text-muted">{providerMeta(r.provider).label}</span>
              <div className="min-w-0">
                {r.behaviour === 'none' ? (
                  <span className="text-xs text-faint">{t('tagUnused')}</span>
                ) : (
                  <div className="flex flex-wrap gap-1">
                    {r.tags.map((tag) => (
                      <span
                        key={tag.handle}
                        title={t(KIND_KEY[tag.kind])}
                        className={`inline-flex max-w-full items-center gap-1 truncate rounded-full px-2 py-0.5 text-xs ${KIND_CLASS[tag.kind]}`}
                      >
                        <span className="truncate">{shown(tag)}</span>
                        <span className="shrink-0 opacity-70">· {t(KIND_KEY[tag.kind])}</span>
                      </span>
                    ))}
                  </div>
                )}
                {r.provider === 'instagram' && r.tags.some((x) => x.kind === 'photo') ? (
                  <p className="mt-1 text-xs text-faint">{t('tagIgNote')}</p>
                ) : null}
                {r.provider === 'linkedin' ? <p className="mt-1 text-xs text-faint">{t('tagLiNote')}</p> : null}
                {r.behaviour === 'plain' ? <p className="mt-1 text-xs text-faint">{t('tagPlainNote')}</p> : null}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <p className="mt-2 text-xs text-faint">{t('tagHint')}</p>
      )}
    </div>
  );
}

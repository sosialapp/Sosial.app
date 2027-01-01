'use client';

import { useEffect, useId, useState } from 'react';
import { X } from '@/components/icons';
import { MAX_TAGS, TAG_LENGTH, addTags } from '@/lib/crm';
import { createClient } from '@/lib/supabase/client';

/** Tags on a customer card (p360). Enter or a comma adds one; tags already in use are suggested. */
export default function CustomerTags({ workspaceId, tags, busy, onChange }: {
  workspaceId: string;
  tags: string[];
  busy: boolean;
  onChange: (tags: string[]) => void;
}) {
  const [text, setText] = useState('');
  const [known, setKnown] = useState<string[]>([]);
  const list = useId();
  useEffect(() => {
    let live = true;
    void createClient().rpc('crm_tags', { p_workspace: workspaceId }).then(({ data }) => {
      if (live && data) setKnown((data as { tag: string }[]).map((t) => t.tag));
    });
    return () => {
      live = false;
    };
  }, [workspaceId]);
  const add = () => {
    if (busy) return;
    const next = addTags(tags, text);
    setText('');
    if (next.length !== tags.length) onChange(next);
  };
  return (
    <section>
      <label className="text-[11px] font-bold uppercase tracking-wide text-faint" htmlFor={`${list}-in`}>Tags</label>
      {tags.length ? (
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {tags.map((t) => (
            <li key={t} className="flex max-w-full items-center rounded-full bg-accent-soft pl-2.5 text-xs text-ink">
              <span className="min-w-0 truncate">{t}</span>
              <button type="button" disabled={busy} onClick={() => onChange(tags.filter((x) => x !== t))} aria-label={`Remove tag ${t}`} className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-soft transition hover:text-ink">
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {tags.length < MAX_TAGS ? (
        <form
          className="mt-2"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <input
            id={`${list}-in`}
            list={list}
            value={text}
            maxLength={TAG_LENGTH + 1}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== ',') return;
              e.preventDefault();
              add();
            }}
            onBlur={() => {
              if (text.trim()) add();
            }}
            placeholder="Add a tag, like VIP"
            autoComplete="off"
            className="field w-full !py-2 text-base lg:text-sm"
          />
          <datalist id={list}>{known.filter((k) => !tags.includes(k)).map((k) => <option key={k} value={k} />)}</datalist>
        </form>
      ) : null}
    </section>
  );
}

'use client';

/**
 * The customer card next to a chat (p337): stage, follow up, assignee and
 * notes. Everything shows at once, no folding sections. Changes save as they
 * are made and only carry the field that changed, so two people working on
 * the same customer never undo each other.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, LoaderCircle, Trash2 } from '@/components/icons';
import { errorBox, when } from '@/components/community/parts';
import { usePostgresChanges } from '@/lib/realtime';
import { createClient } from '@/lib/supabase/client';
import {
  STAGES, followUpPresets, followUpText, followUpTooLate, toLocalInput,
  type CustomerCardRow, type CustomerNoteRow, type InboxTeammate, type Stage,
} from '@/lib/customerCards';

const label = 'text-[11px] font-bold uppercase tracking-wide text-faint';
const chip = 'rounded-full border border-line px-2.5 py-1 text-xs font-bold text-soft transition hover:border-ink hover:text-ink disabled:opacity-50';

export default function CustomerCard({
  conversation,
  card,
  team,
  onSaved,
}: {
  conversation: { id: string; platform: string; last_in_at: string | null };
  card: CustomerCardRow | null;
  /** Everyone who can use this channel, the reader included. */
  team: InboxTeammate[];
  onSaved: (card: CustomerCardRow) => void;
}) {
  const [notes, setNotes] = useState<CustomerNoteRow[] | null>(null);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState('');
  const cardId = card?.id ?? null;
  const self = team.find((p) => p.is_me);
  const me = self?.user_id ?? null;
  // Owners and admins may delete anyone's note.
  const canModerate = self?.role === 'owner' || self?.role === 'admin';
  const nameOf = (id: string | null) => {
    if (!id) return 'Former teammate';
    if (id === me) return 'You';
    return team.find((p) => p.user_id === id)?.name || 'Teammate';
  };

  const seq = useRef(0);
  const loadNotes = useCallback(async () => {
    const run = ++seq.current;
    if (!cardId) {
      setNotes([]);
      return;
    }
    const { data, error } = await createClient()
      .from('customer_notes')
      .select('id,card_id,author_id,body,created_at')
      .eq('card_id', cardId)
      .order('created_at', { ascending: false })
      .limit(100);
    if (run !== seq.current) return;
    if (error) setErr(error.message);
    setNotes((data ?? []) as CustomerNoteRow[]);
  }, [cardId]);
  useEffect(() => {
    void loadNotes();
  }, [loadNotes]);
  usePostgresChanges({
    table: 'customer_notes',
    filter: `card_id=eq.${cardId}`,
    enabled: !!cardId,
    onChange: () => void loadNotes(),
  });

  const save = async (field: 'stage' | 'follow_up_at' | 'assigned_to', value: string | null) => {
    if (saving) return;
    setSaving(field);
    setErr(null);
    const { data, error } = await createClient().rpc('save_customer_card', {
      p_conversation: conversation.id,
      p_changes: { [field]: value },
    });
    setSaving(null);
    if (error) {
      setErr(error.message);
      return;
    }
    if (field === 'follow_up_at') setPicking(false);
    onSaved(data as CustomerCardRow);
  };

  const addNote = async () => {
    const body = draft.trim();
    if (!body || saving) return;
    setSaving('note');
    setErr(null);
    const sb = createClient();
    const { data, error } = await sb.rpc('add_customer_note', { p_conversation: conversation.id, p_body: body });
    if (error) {
      setSaving(null);
      setErr(error.message);
      return;
    }
    const note = data as CustomerNoteRow;
    setDraft('');
    setNotes((n) => [note, ...(n ?? []).filter((x) => x.id !== note.id)]);
    // The first note also creates the card.
    if (!card) {
      const { data: row } = await sb.from('customer_cards').select('*').eq('id', note.card_id).maybeSingle();
      if (row) onSaved(row as CustomerCardRow);
    }
    setSaving(null);
  };

  const removeNote = async (n: CustomerNoteRow) => {
    if (!window.confirm('Delete this note?')) return;
    setErr(null);
    const { error } = await createClient().rpc('delete_customer_note', { p_note: n.id });
    if (error) {
      setErr(error.message);
      return;
    }
    setNotes((list) => (list ?? []).filter((x) => x.id !== n.id));
  };

  const stage: Stage = card?.stage ?? 'new';
  const followUp = card?.follow_up_at ?? null;
  const due = !!followUp && new Date(followUp).getTime() <= Date.now();
  const tooLate = followUpTooLate(conversation.platform, conversation.last_in_at, followUp);

  return (
    <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-4 py-4">
      {err ? <p className={errorBox} role="alert">{err}</p> : null}

      <section>
        <p className={label} id="cc-stage">Stage</p>
        <div className="mt-2 grid grid-cols-2 gap-1.5" role="group" aria-labelledby="cc-stage">
          {STAGES.map((s) => (
            <button
              key={s.value}
              type="button"
              aria-pressed={stage === s.value}
              disabled={saving === 'stage'}
              onClick={() => {
                if (stage !== s.value) void save('stage', s.value);
              }}
              className={`rounded-full border px-2 py-2 text-xs font-bold transition disabled:opacity-60 ${
                stage === s.value ? 'border-accent bg-accent-soft text-ink' : 'border-line text-soft hover:border-ink hover:text-ink'
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>
      </section>

      <section>
        <p className={label}>Follow up</p>
        {followUp ? (
          <div className="mt-2 flex items-center gap-2">
            <p className={`min-w-0 flex-1 text-sm font-bold ${due ? 'text-[#9F2F2D] dark:text-[#f2a8a8]' : 'text-ink'}`}>
              {followUpText(followUp)}
              {due ? ' (due)' : ''}
            </p>
            <button type="button" disabled={saving === 'follow_up_at'} onClick={() => void save('follow_up_at', null)} className={`${chip} inline-flex items-center gap-1`}>
              <Check className="h-3 w-3" aria-hidden="true" />
              Done
            </button>
          </div>
        ) : null}
        <div className="mt-2 flex flex-wrap gap-1.5">
          {followUpPresets().map((p) => (
            <button key={p.label} type="button" disabled={saving === 'follow_up_at'} title={followUpText(p.at.toISOString())} onClick={() => void save('follow_up_at', p.at.toISOString())} className={chip}>
              {p.label}
            </button>
          ))}
          <button
            type="button"
            aria-expanded={picking}
            onClick={() => {
              setPicked(toLocalInput(followUp ? new Date(followUp) : followUpPresets()[1].at));
              setPicking((v) => !v);
            }}
            className={chip}
          >
            Pick a time
          </button>
        </div>
        {picking ? (
          <form
            className="mt-2 flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (picked) void save('follow_up_at', new Date(picked).toISOString());
            }}
          >
            <input type="datetime-local" required aria-label="Follow-up time" value={picked} onChange={(e) => setPicked(e.target.value)} className="field min-w-0 flex-1 !px-2.5 !py-1.5 text-base lg:text-xs" />
            <button type="submit" disabled={!picked || saving === 'follow_up_at'} className="btn btn-primary !px-3 !py-1.5 !text-xs">Set</button>
          </form>
        ) : null}
        {tooLate ? <p className="mt-2 text-xs leading-relaxed text-muted">{tooLate}</p> : null}
      </section>

      {team.length > 1 ? (
        <section>
          <label className={label} htmlFor="cc-assigned">Assigned to</label>
          <select
            id="cc-assigned"
            value={card?.assigned_to ?? ''}
            disabled={saving === 'assigned_to'}
            onChange={(e) => void save('assigned_to', e.target.value || null)}
            className="field mt-2 w-full !py-2 text-base lg:text-sm"
          >
            <option value="">Nobody</option>
            {card?.assigned_to && !team.some((p) => p.user_id === card.assigned_to) ? (
              <option value={card.assigned_to}>Teammate without this channel</option>
            ) : null}
            {team.map((p) => (
              <option key={p.user_id} value={p.user_id}>
                {p.name || 'Teammate'}
                {p.is_me ? ' (you)' : ''}
              </option>
            ))}
          </select>
        </section>
      ) : null}

      <section>
        <label className={label} htmlFor="cc-note">Notes</label>
        <form
          className="mt-2"
          onSubmit={(e) => {
            e.preventDefault();
            void addNote();
          }}
        >
          <textarea
            id="cc-note"
            rows={2}
            maxLength={2000}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Only your team sees this"
            className="field w-full resize-none text-base lg:text-sm"
          />
          {draft.trim() ? (
            <button type="submit" disabled={saving === 'note'} className="btn btn-primary mt-2 !px-3 !py-1.5 !text-xs">
              {saving === 'note' ? 'Saving…' : 'Add note'}
            </button>
          ) : null}
        </form>
        {notes === null ? (
          <LoaderCircle className="mt-3 h-4 w-4 animate-spin text-faint" aria-hidden="true" />
        ) : (
          <ul className="mt-3 space-y-3">
            {notes.map((n) => (
              <li key={n.id}>
                <div className="flex items-center gap-2 text-[11px] text-faint">
                  <span className="min-w-0 truncate font-bold text-soft">{nameOf(n.author_id)}</span>
                  <span className="shrink-0" title={new Date(n.created_at).toLocaleString()}>{when(n.created_at)}</span>
                  {canModerate || (me && n.author_id === me) ? (
                    <button type="button" onClick={() => void removeNote(n)} aria-label="Delete note" className="ml-auto grid h-7 w-7 shrink-0 place-items-center rounded-full transition hover:bg-surface hover:text-ink">
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
                <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-ink">{n.body}</p>
              </li>
            ))}
          </ul>
        )}
      </section>

      {card?.updated_by ? (
        <p className="text-[11px] text-faint">
          Last changed by {nameOf(card.updated_by) === 'You' ? 'you' : nameOf(card.updated_by)} · {when(card.updated_at)}
        </p>
      ) : null}
    </div>
  );
}

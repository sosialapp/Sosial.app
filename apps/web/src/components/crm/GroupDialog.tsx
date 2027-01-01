'use client';

import { useState } from 'react';
import { LoaderCircle, Trash2 } from '@/components/icons';
import { errorBox } from '@/components/community/parts';
import CrmDialog, { fieldLabel, fieldText } from '@/components/crm/CrmDialog';
import { sameRules, type CrmGroup, type Rules } from '@/lib/leads';
import { createClient } from '@/lib/supabase/client';

/** Saves the filters on the page as a group, or renames, updates or deletes one (p374). */
export default function GroupDialog({ workspaceId, group, rules, describe, onClose, onSaved }: {
  workspaceId: string;
  /** Null makes a new one. */
  group: CrmGroup | null;
  /** The filters on the page now. */
  rules: Rules;
  describe: (r: Rules) => string;
  onClose: () => void;
  /** Null: the group was deleted. */
  onSaved: (group: CrmGroup | null) => void;
}) {
  const [name, setName] = useState(group?.name ?? '');
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const changed = !!group && !sameRules(group.rules, rules);

  const save = async () => {
    if (busy) return;
    if (!name.trim()) return setErr('Give the group a name.');
    setBusy('save');
    setErr(null);
    const { data, error } = await createClient().rpc('save_crm_group', { p_workspace: workspaceId, p_group: group?.id ?? null, p_name: name.trim(), p_rules: rules });
    setBusy(null);
    if (error) return setErr(error.message);
    onSaved(data as CrmGroup);
  };
  const remove = async () => {
    if (!group || busy || !window.confirm(`Delete the group "${group.name}"? The people in it stay.`)) return;
    setBusy('delete');
    setErr(null);
    const { error } = await createClient().rpc('delete_crm_group', { p_group: group.id });
    setBusy(null);
    if (error) return setErr(error.message);
    onSaved(null);
  };

  return (
    <CrmDialog
      title={group ? 'Group' : 'New group'}
      busy={!!busy}
      onClose={onClose}
      onSubmit={() => void save()}
      foot={
        <>
          {group ? (
            <button type="button" onClick={() => void remove()} disabled={!!busy} aria-label="Delete group" title="Delete group" className="grid h-10 w-10 place-items-center rounded-full text-soft transition hover:bg-[#fde8e8] hover:text-[#b42318]">
              {busy === 'delete' ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Trash2 className="h-4 w-4" aria-hidden="true" />}
            </button>
          ) : null}
          <button type="submit" disabled={!!busy} className="btn btn-bolt ml-auto min-w-24">
            {busy === 'save' ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}Save
          </button>
        </>
      }
    >
      <label className="mt-3 block">
        <span className={fieldLabel}>Name</span>
        <input data-first value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="Hot leads" className={fieldText} />
      </label>
      <p className={`${fieldLabel} mt-3`}>Who is in it</p>
      <p className="rounded-2xl bg-surface px-3 py-2 text-sm break-words">{describe(rules)}</p>
      <p className="mt-2 text-xs leading-relaxed text-muted">
        {changed ? 'Saving changes the group to the filters you picked now.' : 'People join and leave this group by themselves when their card changes.'}
      </p>
      {err ? <p className={`${errorBox} mt-3`} role="alert">{err}</p> : null}
    </CrmDialog>
  );
}

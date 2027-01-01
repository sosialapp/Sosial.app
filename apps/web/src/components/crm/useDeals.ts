'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { toDeal, type Deal } from '@/lib/crm';
import { usePostgresChanges } from '@/lib/realtime';
import { createClient } from '@/lib/supabase/client';

/** The board's deals, kept live. Null until the first answer. */
export function useDeals(workspaceId: string) {
  const [deals, setDeals] = useState<Deal[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const seq = useRef(0);
  /** Moves still being saved: a reload that started before them must not undo them. */
  const moving = useRef(0);

  const reload = useCallback(async () => {
    const run = ++seq.current;
    const { data, error } = await createClient().rpc('deal_board', { p_workspace: workspaceId });
    if (run !== seq.current || moving.current) return;
    if (error) {
      setErr(error.message);
      setDeals((d) => d ?? []);
      return;
    }
    setDeals(((data ?? []) as Deal[]).map(toDeal));
  }, [workspaceId]);

  useEffect(() => {
    void reload();
    // A deal a teammate deleted sends no event we can filter on; coming back catches it.
    const onFocus = () => void reload();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [reload]);
  usePostgresChanges({ table: 'deals', filter: `workspace_id=eq.${workspaceId}`, onChange: () => void reload() });
  // How warm someone is and who they are sits on their card.
  usePostgresChanges({ table: 'customer_cards', filter: `workspace_id=eq.${workspaceId}`, debounceMs: 1000, onChange: () => void reload() });

  /** Shows the move at once, puts it back if the database refuses. */
  const move = useCallback(async (id: string, stageId: string) => {
    setErr(null);
    moving.current += 1;
    setDeals((list) => {
      const hit = list?.find((d) => d.id === id);
      return hit && list ? [{ ...hit, stage_id: stageId, stage_at: new Date().toISOString() }, ...list.filter((d) => d.id !== id)] : list;
    });
    const { error } = await createClient().rpc('save_deal', { p_workspace: workspaceId, p_deal: id, p_changes: { stage_id: stageId } });
    moving.current -= 1;
    if (error) setErr(error.message);
    await reload();
  }, [workspaceId, reload]);

  return { deals, err, reload, move };
}

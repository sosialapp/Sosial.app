import 'server-only';
import { supabaseAdmin } from '@/lib/supabase/admin';

/**
 * Free trial on every paid plan, web (Stripe) and Android (Google Play).
 * Stripe and Google own the trial window; the app only needs to know whether
 * this owner still qualifies for one.
 */
export const TRIAL_DAYS = 7;

/**
 * One trial per OWNER, ever — not per workspace, so creating a second brand
 * does not reset it. True when none of the workspaces this owner owns has a
 * trial_started_at. Fails closed: a broken service-role read must never hand
 * out a second trial, it just checks out without one.
 */
export async function trialAvailable(workspaceId: string): Promise<boolean> {
  try {
    const admin = supabaseAdmin();
    const { data: ws, error: wsErr } = await admin
      .from('workspaces')
      .select('owner_id')
      .eq('id', workspaceId)
      .maybeSingle();
    if (wsErr) {
      console.error('[trial] owner read failed:', wsErr.message);
      return false;
    }
    const ownerId = (ws as { owner_id?: string | null } | null)?.owner_id;
    if (!ownerId) return false;

    const { data, error } = await admin
      .from('subscriptions')
      .select('trial_started_at, workspaces!inner(owner_id)')
      .eq('workspaces.owner_id', ownerId)
      .not('trial_started_at', 'is', null)
      .limit(1);
    if (error) {
      console.error('[trial] history read failed:', error.message);
      return false;
    }
    return !data?.length;
  } catch (err) {
    console.error('[trial] falling back to no trial:', err);
    return false;
  }
}

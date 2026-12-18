import 'server-only';
import { supabaseAdmin } from '@/lib/supabase/admin';

/**
 * Free trial on every paid plan, web (Stripe) and Android (Google Play).
 * Stripe and Google own the trial window; the app only needs to know whether
 * this owner still qualifies for one.
 */
export const TRIAL_DAYS = 7;

/**
 * One trial per OWNER, forever. Eligibility is recorded permanently in
 * owner_trial_history, which is never removed when a subscription is
 * cancelled, replaced, or its workspace changes. Existing
 * subscriptions.trial_started_at rows are checked as a legacy fallback.
 * Fails closed: a broken service-role read never grants another trial.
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

    const { data: history, error: historyErr } = await admin
      .from('owner_trial_history')
      .select('user_id')
      .eq('user_id', ownerId)
      .maybeSingle();
    if (historyErr) {
      console.error('[trial] history read failed:', historyErr.message);
      return false;
    }
    if (history) return false;

    // Legacy fallback for any subscription that predates the history table.
    const { data, error } = await admin
      .from('subscriptions')
      .select('trial_started_at, workspaces!inner(owner_id)')
      .eq('workspaces.owner_id', ownerId)
      .not('trial_started_at', 'is', null)
      .limit(1);
    if (error) {
      console.error('[trial] legacy history read failed:', error.message);
      return false;
    }
    return !data?.length;
  } catch (err) {
    console.error('[trial] falling back to no trial:', err);
    return false;
  }
}

/**
 * Atomically claim the owner's one trial. Returns false when the owner has
 * already used a trial or the claim could not be made.
 */
export async function claimOwnerTrial(
  workspaceId: string,
  plan: string | null,
  source: string,
): Promise<boolean> {
  try {
    const admin = supabaseAdmin();
    const { data, error } = await admin.rpc('claim_owner_trial', {
      p_workspace_id: workspaceId,
      p_plan: plan,
      p_source: source,
    });
    if (error) {
      console.error('[trial] claim failed:', error.message);
      return false;
    }
    return data === true;
  } catch (err) {
    console.error('[trial] claim error:', err);
    return false;
  }
}

/** Release a claim made moments ago when the provider call itself failed. */
export async function releaseOwnerTrial(workspaceId: string, source: string): Promise<void> {
  try {
    await supabaseAdmin()
      .from('owner_trial_history')
      .delete()
      .eq('workspace_id', workspaceId)
      .eq('source', source);
  } catch (err) {
    console.error('[trial] release failed:', err);
  }
}

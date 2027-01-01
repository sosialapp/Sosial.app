import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * p343 for code that uses the service role: do this person's posts wait for an
 * owner or admin? True for a teammate with the member role, and fail closed
 * for anyone who is not an active owner or admin. False for workspace owners,
 * pay-as-you-go owners without a team row and old keys with no known maker.
 * Throws when a check fails, so nothing slips out.
 */
export async function needsApproval(
  admin: SupabaseClient,
  workspaceId: string,
  userId: string | null | undefined,
): Promise<boolean> {
  if (!userId) return false;
  const { data, error } = await admin
    .from('workspace_members')
    .select('role')
    .eq('workspace_id', workspaceId)
    .eq('user_id', userId)
    .eq('status', 'active')
    .maybeSingle();
  if (error) throw new Error('Could not check your team role. Try again.');
  if (data) return (data as { role?: string }).role === 'member';
  // No active team row: the workspace owner still counts as owner; anybody
  // else (including a removed member) fails closed to approval.
  const { data: ws, error: wsErr } = await admin
    .from('workspaces')
    .select('owner_id')
    .eq('id', workspaceId)
    .maybeSingle();
  if (wsErr) throw new Error('Could not check the workspace owner. Try again.');
  return (ws as { owner_id?: string } | null)?.owner_id !== userId;
}

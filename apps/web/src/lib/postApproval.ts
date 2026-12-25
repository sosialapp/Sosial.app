import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * p343 for code that uses the service role: do this person's posts wait for an
 * owner or admin? True for a teammate with the member role. False for owners,
 * admins, pay-as-you-go accounts (their owner has no team row) and old keys
 * with no known maker. Throws when the check fails, so nothing slips out.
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
  return (data as { role?: string } | null)?.role === 'member';
}

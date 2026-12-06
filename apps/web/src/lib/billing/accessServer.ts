import 'server-only';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { canManageBilling } from './access';

interface BillingCaller {
  user: { id: string };
  workspace: { id: string; role: string | null | undefined };
}

/** Server check for the billing routes: the owner, or an admin whose
 *  can_manage_billing flag the owner switched on. Read with the service role
 *  so a stale or missing client session cannot fake the flag. */
export async function callerCanManageBilling(ctx: BillingCaller): Promise<boolean> {
  const role = ctx.workspace.role;
  if (role === 'owner') return true;
  if (role !== 'admin') return false;
  const { data } = await supabaseAdmin()
    .from('workspace_members')
    .select('can_manage_billing')
    .eq('workspace_id', ctx.workspace.id)
    .eq('user_id', ctx.user.id)
    .eq('status', 'active')
    .maybeSingle();
  return canManageBilling(role, (data as { can_manage_billing?: boolean } | null)?.can_manage_billing === true);
}

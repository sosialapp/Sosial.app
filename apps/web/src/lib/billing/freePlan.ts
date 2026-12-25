import 'server-only';
import { NO_FREE_LIMITS, parseFreePlan, type FreePlanStatus } from '@/lib/freePlan';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { selfHosted } from './entitlement';

/** The Free plan limits covering a workspace. A failed read locks nothing: the database still enforces the post limit. */
export async function getFreePlan(workspaceId: string): Promise<FreePlanStatus> {
  if (selfHosted()) return NO_FREE_LIMITS;
  try {
    const { data, error } = await supabaseAdmin().rpc('free_plan_status', { p_workspace_id: workspaceId });
    return error ? NO_FREE_LIMITS : parseFreePlan(data);
  } catch {
    return NO_FREE_LIMITS;
  }
}

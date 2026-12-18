import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ZapStatus } from './limits';

/**
 * Zap beta gate (p264). Every Zap screen, job and API checks this first: a
 * workspace not on the beta list gets nothing. Any error counts as "off".
 */
export async function zapEnabled(sb: SupabaseClient, workspaceId: string): Promise<boolean> {
  const { data, error } = await sb.rpc('zap_enabled', { p_workspace_id: workspaceId });
  return !error && data === true;
}

/** Limits, this month's use and X credit for the Zap page. null on error. */
export async function zapStatus(sb: SupabaseClient, workspaceId: string): Promise<ZapStatus | null> {
  const { data, error } = await sb.rpc('zap_status', { p_workspace_id: workspaceId });
  return error || !data ? null : (data as ZapStatus);
}

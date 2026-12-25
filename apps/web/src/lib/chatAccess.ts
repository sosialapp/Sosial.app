import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Which channels' chats a person may read and answer (p339), for code that
 * uses the service role and so skips row level security.
 *   null      no limit: owners, admins, teammates with all channels
 *   [ids]     only these channels
 *   []        none
 * userId null is an old API key with no known creator, which acts for the
 * whole workspace. If the check itself fails nothing is shown.
 */
export type ChannelLimit = string[] | null;

export async function channelLimit(
  admin: SupabaseClient,
  workspaceId: string,
  userId: string | null | undefined,
): Promise<ChannelLimit> {
  if (!userId) return null;
  const { data, error } = await admin.rpc('member_channel_limit', { p_user: userId, p_workspace: workspaceId });
  if (error) return [];
  return Array.isArray(data) ? data.map(String) : null;
}

export function channelAllowed(limit: ChannelLimit, channelId: string | null | undefined): boolean {
  return limit === null || (!!channelId && limit.includes(channelId));
}

export const NO_CHANNEL_ACCESS = 'You do not have access to this channel. Ask an owner or admin of your team.';

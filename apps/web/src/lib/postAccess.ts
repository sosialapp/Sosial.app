import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { channelAllowed, channelLimit } from '@/lib/chatAccess';

export const NO_POST_ACCESS = 'This post goes to a channel you do not have access to. Ask an owner or admin of your team.';

/**
 * p342 for code that uses the service role: may this person change, schedule
 * or delete this post? Not when one of its channels is not theirs in Team.
 * A post that does not exist passes, so the caller can answer "not found".
 */
export async function postLocked(
  admin: SupabaseClient,
  workspaceId: string,
  userId: string | null | undefined,
  postId: string,
): Promise<{ ok: false; code: 'forbidden'; message: string } | null> {
  const limit = await channelLimit(admin, workspaceId, userId);
  if (limit === null) return null;
  const { data, error } = await admin
    .from('post_targets')
    .select('channel_id, posts!inner(workspace_id)')
    .eq('post_id', postId)
    .eq('posts.workspace_id', workspaceId);
  const rows = (data ?? []) as { channel_id: string | null }[];
  if (!error && rows.every((t) => !t.channel_id || channelAllowed(limit, t.channel_id))) return null;
  return { ok: false, code: 'forbidden', message: NO_POST_ACCESS };
}

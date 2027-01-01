import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Changing the text of a saved post outside Create (REST, MCP, Notion).
 * Networks publish post_targets.caption, not posts.body, so the new text has
 * to be written on every channel that follows the shared one. A channel with
 * its own text keeps it.
 */

export interface TextTarget {
  id: string;
  provider: string;
  caption: string | null;
  options: unknown;
  status: string;
}

/** Channels that have not gone out: only these can still change. */
export const EDITABLE = ['pending', 'queued', 'ready', 'needs_approval', 'failed'];

const isThread = (t: TextTarget) => {
  const parts = (t.options as { thread?: unknown } | null)?.thread;
  return Array.isArray(parts) && parts.length > 1;
};

export async function loadTextTargets(admin: SupabaseClient, postId: string): Promise<TextTarget[]> {
  const { data, error } = await admin
    .from('post_targets')
    .select('id, provider, caption, options, status')
    .eq('post_id', postId);
  if (error) throw new Error(error.message);
  return (data ?? []) as TextTarget[];
}

/** Who gets the new text, who keeps their own, and whether this is a thread (its parts are separate texts). */
export function splitByText(targets: TextTarget[], oldBody: string | null) {
  const open = targets.filter((t) => EDITABLE.includes(t.status));
  const shared = (oldBody ?? '').trim();
  const follows = (t: TextTarget) => t.caption === null || t.caption.trim() === shared;
  return {
    thread: targets.some(isThread),
    following: open.filter(follows),
    own: open.filter((t) => !follows(t)),
  };
}

/** Write the new shared text on the channels that follow it. Call before posts.body changes. */
export async function writeSharedText(admin: SupabaseClient, following: TextTarget[], text: string): Promise<void> {
  if (following.length === 0) return;
  const { error } = await admin
    .from('post_targets')
    .update({ caption: text.trim() })
    .in('id', following.map((t) => t.id))
    .in('status', EDITABLE);
  if (error) throw new Error(error.message);
}

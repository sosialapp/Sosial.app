import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Take a scheduled post off the schedule (the phone app has the same in
 * src/utils/cancelPost.ts). Nothing out yet: the post is a draft again.
 * Some channels already posted (each can have its own time): the rest are
 * skipped and the post counts as sent, because a draft cannot be live.
 */

/** Channels that have not gone out yet. */
const WAITING = ['pending', 'queued', 'needs_approval', 'ready'];
/** A channel this close after its time is most likely being posted right now. */
const DUE_MS = 2 * 60_000;

export type AfterCancel = 'draft' | 'sent' | 'partial';
type Target = { id: string; status: string; scheduled_at: string | null; sent_at: string | null };

/** The post is on its way to a network, so cancelling can no longer stop it. */
export class GoingOutError extends Error {}

/** True while a channel is being posted, as far as its own row tells. */
export function goingOut(targets: { status: string; scheduled_at: string | null }[], now = Date.now()): boolean {
  return targets.some((t) => {
    if (t.status === 'publishing') return true;
    const late = t.scheduled_at ? now - Date.parse(t.scheduled_at) : -1;
    return t.status === 'queued' && late >= 0 && late < DUE_MS;
  });
}

export async function takeOffSchedule(
  sb: SupabaseClient,
  postId: string,
): Promise<{ status: AfterCancel; targetIds: string[] }> {
  const { data, error } = await sb.from('post_targets').select('id, status, scheduled_at, sent_at').eq('post_id', postId);
  if (error) throw new Error(error.message);
  const targets = (data ?? []) as Target[];
  if (targets.some((t) => t.status === 'publishing')) throw new GoingOutError('This post is publishing right now. Try again in a minute.');

  const sent = targets.filter((t) => t.status === 'sent');
  const targetIds = targets.filter((t) => WAITING.includes(t.status)).map((t) => t.id);
  // Channels before the post: they are what goes out. If the second write
  // fails, the post still shows as scheduled but nothing is published.
  if (targetIds.length) {
    const { data: done, error: tErr } = await sb
      .from('post_targets')
      .update(sent.length ? { status: 'skipped' } : { status: 'pending', scheduled_at: null })
      .in('id', targetIds)
      .in('status', WAITING)
      .select('id');
    if (tErr) throw new Error(tErr.message);
    if ((done ?? []).length < targetIds.length) throw new Error('Not every channel could be stopped. Reload the page and check the post.');
  }

  const status: AfterCancel = !sent.length ? 'draft' : targets.some((t) => t.status === 'failed') ? 'partial' : 'sent';
  const lastSent = sent.map((t) => t.sent_at).filter(Boolean).sort().at(-1) ?? new Date().toISOString();
  const { data: post, error: pErr } = await sb
    .from('posts')
    .update(status === 'draft' ? { status, scheduled_at: null } : { status, sent_at: lastSent })
    .eq('id', postId)
    .select('id');
  if (pErr) throw new Error(pErr.message);
  if (!post?.length) throw new Error('Cancel was blocked (permissions). Reload the page and try again.');
  return { status, targetIds };
}

/** The same for a signed-in person, for one post or every part of a thread. */
export async function cancelScheduled(sb: SupabaseClient, postIds: string[]): Promise<void> {
  const { data, error } = await sb.from('post_targets').select('status, scheduled_at').in('post_id', postIds);
  if (error) throw new Error(error.message);
  if (goingOut((data ?? []) as Target[])) throw new GoingOutError('going out');
  for (const id of postIds) await takeOffSchedule(sb, id);
}

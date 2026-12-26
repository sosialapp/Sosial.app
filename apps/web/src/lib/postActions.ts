import type { SupabaseClient } from '@supabase/supabase-js';
import { assertTikTokTargetsReady, deletePost, friendlyLimit, openApproval, reschedulePost } from '@/lib/posts';
import { needsApproval } from '@/lib/postApproval';

/**
 * Post lifecycle actions shared by the REST API (/api/v1/posts/:id) and the
 * MCP tools, so both surfaces validate, schedule and delete the same way.
 * Every action is workspace-scoped: a post id from another workspace is
 * reported as not found, never touched.
 */

export type ActionCode = 'forbidden' | 'not_found' | 'validation_failed' | 'scheduled_in_past';
export type ActionResult<T> = { ok: true; data: T } | { ok: false; code: ActionCode; message: string };

const okR = <T>(data: T): ActionResult<T> => ({ ok: true, data });
const failR = (code: ActionCode, message: string): ActionResult<never> => ({ ok: false, code, message });

/** Statuses whose post has (or is being) sent: no edits, no schedule changes. */
const SENT_STATUSES = new Set(['publishing', 'sent', 'partial']);
const LEAD_MS = 5 * 60_000;

/** Resolve an ISO time to UTC + a display zone; null when unparseable. */
export function resolveTime(iso: string, timezone?: string): { utc: string; local: string; zone: string } | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  let zone = timezone || 'UTC';
  try {
    Intl.DateTimeFormat(undefined, { timeZone: zone });
  } catch {
    zone = 'UTC';
  }
  const local = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone, dateStyle: 'medium', timeStyle: 'short',
  }).format(d);
  return { utc: d.toISOString(), local, zone };
}

type PostRow = { id: string; status: string; scheduled_at: string | null; timezone: string | null };

async function loadPost(admin: SupabaseClient, workspaceId: string, postId: string): Promise<PostRow | null> {
  const { data } = await admin
    .from('posts')
    .select('id, status, scheduled_at, timezone')
    .eq('id', postId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  return (data as PostRow | null) ?? null;
}

/** One post with each channel's outcome (published URL or error) and media. */
export async function getPostDetail(admin: SupabaseClient, workspaceId: string, postId: string) {
  const { data } = await admin
    .from('posts')
    .select('id, title, body, status, scheduled_at, timezone, sent_at, created_at, post_targets(channel_id, provider, status, scheduled_at, sent_at, remote_url, last_error), post_media(position, media_assets(id, kind, mime_type, byte_size))')
    .eq('id', postId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (!data) return failR('not_found', 'Post not found in this workspace.');
  return okR(data as Record<string, unknown>);
}

export interface ScheduledInfo {
  post_id: string;
  /** waiting_for_approval: a teammate's post, it goes out once an owner or admin approves it (p343). */
  status: 'scheduled' | 'waiting_for_approval';
  scheduled_at: string;
  resolved_time: { utc: string; local: string; timezone: string };
}

const roleCheckFailed = () => failR('validation_failed', 'Could not check your team role. Try again.');

/** Send a post to Approvals: nothing goes out until an owner or admin approves it. */
async function holdForApproval(
  admin: SupabaseClient,
  workspaceId: string,
  postId: string,
  userId: string,
): Promise<string | null> {
  const { error } = await admin.from('posts').update({ status: 'approval' }).eq('id', postId).eq('workspace_id', workspaceId);
  if (error) return friendlyLimit(error.message);
  const { error: tErr } = await admin
    .from('post_targets')
    .update({ status: 'needs_approval' })
    .eq('post_id', postId)
    .in('status', ['pending', 'queued']);
  if (tErr) return friendlyLimit(tErr.message);
  try {
    await openApproval(admin, postId, workspaceId, userId);
  } catch (e) {
    return friendlyLimit(e instanceof Error ? e.message : 'Could not request approval.');
  }
  return null;
}

/**
 * Put a draft (or an already queued post) on the schedule at `iso`. userId is
 * who asks: a teammate's draft goes to Approvals instead (p343).
 */
export async function schedulePostAction(
  admin: SupabaseClient,
  workspaceId: string,
  postId: string,
  iso: string,
  timezone?: string,
  userId?: string | null,
): Promise<ActionResult<ScheduledInfo>> {
  const post = await loadPost(admin, workspaceId, postId);
  if (!post) return failR('not_found', 'Post not found in this workspace.');
  if (post.status !== 'draft' && post.status !== 'queued') {
    return failR('validation_failed', `Only drafts or queued posts can be scheduled (status: ${post.status}).`);
  }
  const when = resolveTime(iso, timezone ?? post.timezone ?? undefined);
  if (!when) return failR('validation_failed', 'scheduled_at is not a valid ISO 8601 datetime.');
  if (new Date(when.utc).getTime() < Date.now() + LEAD_MS) {
    return failR('scheduled_in_past', 'scheduled_at must be at least 5 minutes in the future.');
  }
  let hold = false;
  if (post.status === 'draft') {
    try {
      hold = await needsApproval(admin, workspaceId, userId);
    } catch {
      return roleCheckFailed();
    }
  }
  try {
    // A draft only enters the scheduler once its TikTok audience is set.
    if (post.status === 'draft') await assertTikTokTargetsReady(admin, postId);
    await reschedulePost(admin, postId, when.utc);
  } catch (e) {
    return failR('validation_failed', friendlyLimit(e instanceof Error ? e.message : 'Could not schedule.'));
  }
  if (hold) {
    const failed = await holdForApproval(admin, workspaceId, postId, String(userId));
    if (failed) {
      await admin.from('posts').update({ status: 'draft', scheduled_at: post.scheduled_at }).eq('id', postId);
      return failR('validation_failed', failed);
    }
  } else if (post.status === 'draft') {
    // Drafts enter the scheduler the same way the app does it.
    await admin.from('posts').update({ status: 'queued' }).eq('id', postId);
    const { error } = await admin
      .from('post_targets')
      .update({ status: 'queued', scheduled_at: when.utc })
      .eq('post_id', postId)
      .in('status', ['pending']);
    if (error) {
      // Over the plan's limit: keep it a draft instead of an empty "scheduled" post.
      await admin.from('posts').update({ status: 'draft', scheduled_at: post.scheduled_at }).eq('id', postId);
      return failR('validation_failed', friendlyLimit(error.message));
    }
  }
  return okR({
    post_id: postId,
    status: hold ? 'waiting_for_approval' : 'scheduled',
    scheduled_at: when.utc,
    resolved_time: { utc: when.utc, local: when.local, timezone: when.zone },
  });
}

/** Take a queued post off the schedule; it goes back to draft. */
export async function unschedulePostAction(
  admin: SupabaseClient,
  workspaceId: string,
  postId: string,
): Promise<ActionResult<{ post_id: string; status: 'draft' }>> {
  const post = await loadPost(admin, workspaceId, postId);
  if (!post) return failR('not_found', 'Post not found in this workspace.');
  if (SENT_STATUSES.has(post.status)) {
    return failR('validation_failed', 'This post has already been sent (or is mid-flight) and cannot be unscheduled.');
  }
  await admin.from('posts').update({ status: 'draft', scheduled_at: null }).eq('id', postId).eq('workspace_id', workspaceId);
  await admin
    .from('post_targets')
    .update({ status: 'pending', scheduled_at: null })
    .eq('post_id', postId)
    .in('status', ['queued', 'ready']);
  return okR({ post_id: postId, status: 'draft' });
}

export interface UpdateInput {
  content?: string;
  title?: string;
  scheduled_at?: string;
  timezone?: string;
}

/**
 * Edit text and/or time. Moving the time of a draft schedules it (same as
 * schedulePostAction); posts that are sent or mid-flight can't be edited,
 * since the change would never reach the networks. When a teammate (userId)
 * changes the text of an approved post, it goes back to Approvals (p343).
 */
export async function updatePostAction(
  admin: SupabaseClient,
  workspaceId: string,
  postId: string,
  input: UpdateInput,
  userId?: string | null,
): Promise<ActionResult<{ post_id: string; updated: true; scheduled?: ScheduledInfo; status?: 'waiting_for_approval' }>> {
  const post = await loadPost(admin, workspaceId, postId);
  if (!post) return failR('not_found', 'Post not found in this workspace.');
  if (SENT_STATUSES.has(post.status)) {
    return failR('validation_failed', `Cannot edit a post with status “${post.status}”.`);
  }
  if (input.content !== undefined && !input.content.trim()) {
    return failR('validation_failed', 'content must not be empty.');
  }

  // Validate the time before writing anything, so a bad time never leaves
  // the text half-saved.
  if (input.scheduled_at !== undefined) {
    if (post.status !== 'draft' && post.status !== 'queued') {
      return failR('validation_failed', `Cannot reschedule a post with status “${post.status}”.`);
    }
    const when = resolveTime(input.scheduled_at, input.timezone ?? post.timezone ?? undefined);
    if (!when) return failR('validation_failed', 'scheduled_at is not a valid ISO 8601 datetime.');
    if (new Date(when.utc).getTime() < Date.now() + LEAD_MS) {
      return failR('scheduled_in_past', 'scheduled_at must be at least 5 minutes in the future.');
    }
  }

  const patch: Record<string, unknown> = {};
  if (input.content !== undefined) patch.body = input.content;
  if (input.title !== undefined) patch.title = input.title;
  let hold = false;
  if (post.status !== 'draft' && Object.keys(patch).length > 0) {
    try {
      hold = await needsApproval(admin, workspaceId, userId);
    } catch {
      return roleCheckFailed();
    }
  }

  let scheduled: ScheduledInfo | undefined;
  if (hold && post.status === 'queued') {
    // New time first (it needs a queued post), then off the schedule, and only
    // then the new text, so unapproved text is never on a post that can go out.
    if (input.scheduled_at !== undefined) {
      const r = await schedulePostAction(admin, workspaceId, postId, input.scheduled_at, input.timezone, userId);
      if (!r.ok) return r;
      scheduled = { ...r.data, status: 'waiting_for_approval' };
    }
    const failed = await holdForApproval(admin, workspaceId, postId, String(userId));
    if (failed) return failR('validation_failed', failed);
  }
  if (Object.keys(patch).length > 0) {
    const { error } = await admin.from('posts').update(patch).eq('id', postId).eq('workspace_id', workspaceId);
    if (error) return failR('validation_failed', friendlyLimit(error.message));
  }

  if (input.scheduled_at !== undefined && !scheduled) {
    const r = await schedulePostAction(admin, workspaceId, postId, input.scheduled_at, input.timezone, userId);
    if (!r.ok) return r;
    scheduled = r.data;
  }
  return okR({ post_id: postId, updated: true, ...(scheduled ? { scheduled } : {}), ...(hold && post.status === 'queued' ? { status: 'waiting_for_approval' as const } : {}) });
}

/** Delete a post and its per-channel targets from Sosial. */
export async function deletePostAction(
  admin: SupabaseClient,
  workspaceId: string,
  postId: string,
): Promise<ActionResult<{ post_id: string; deleted: true }>> {
  const post = await loadPost(admin, workspaceId, postId);
  if (!post) return failR('not_found', 'Post not found in this workspace.');
  if (post.status === 'publishing') {
    return failR('validation_failed', 'This post is publishing right now. Try again in a minute.');
  }
  // PAYG zero-retention: deleting a draft/queued post must also delete the
  // media attached to it instead of leaving it in the media library forever.
  const { data: paygRow } = await admin
    .from('posts')
    .select('api_payg, post_media(media_id)')
    .eq('id', postId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  const paygMedia = (paygRow as { api_payg?: boolean; post_media?: { media_id: string }[] } | null)?.api_payg
    ? ((paygRow as { post_media?: { media_id: string }[] }).post_media ?? []).map((m) => m.media_id).filter(Boolean)
    : [];
  try {
    await deletePost(admin, postId);
  } catch (e) {
    return failR('validation_failed', e instanceof Error ? e.message : 'Could not delete the post.');
  }
  if (paygMedia.length) {
    await admin.from('job_queue').upsert(
      paygMedia.map((mediaId) => ({
        kind: 'cleanup_media',
        payload: { media_id: mediaId },
        run_at: new Date().toISOString(),
        idempotency_key: `cleanup_media:${mediaId}`,
      })),
      { onConflict: 'idempotency_key', ignoreDuplicates: true },
    );
  }
  return okR({ post_id: postId, deleted: true });
}

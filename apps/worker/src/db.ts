/**
 * Supabase access over HTTPS (PostgREST + RPC) with the service_role key.
 * No pg driver, SKIP LOCKED lives inside the claim_job RPC, so this stays
 * a plain Node fetch client that runs anywhere.
 */
import { required, env } from './env';

export interface Job {
  id: number;
  kind:
    | 'publish_target'
    | 'youtube_refresh'
    | 'refresh_token'
    | 'snapshot_analytics'
    | 'cleanup_media'
    | 'send_invite'
    | 'sync_avatars'
    | 'send_push'
    | 'delete_post_target'
    // unified inbox/comments (p92 engine, see src/sync.ts)
    | 'sync_inbox'
    | 'sync_comments'
    | 'send_message'
    | 'whatsapp_campaign'
    | 'reply_comment'
    | 'moderate_comment'
    | 'meta_subscribe'
    // keyword auto-replies (p115, see src/autoReply.ts)
    | 'auto_reply'
    // phone push for a result: sent / failed / channel expired (p136, see src/pushResults.ts)
    | 'push_user'
    // weekly content bank auto-learn: best posts → style examples (p213)
    | 'learn_bank'
    // TikTok Shop orders and commission (p331, see src/tiktokShopOrders.ts)
    | 'sync_shop_orders'
    // orders of a WooCommerce shop for the CRM (p381, see src/crmShops.ts)
    | 'sync_crm_shop'
    // Posts view (p248): refresh the latest 50, delete any of them on the network
    | 'sync_channel_posts'
    | 'delete_channel_post'
    // reserved by p248 for the DM and mentions phases
    | 'send_private_reply'
    | 'start_conversation'
    | 'sync_mentions'
    | 'zap_daily'
    | 'zap_report'
    | 'zap_chat_post'
    | 'cleanup_payg_post'
    // files of a deleted workspace, account or channel (p355, see src/cleanupFiles.ts)
    | 'cleanup_files'
    // WhatsApp (p364, see src/whatsapp.ts): files from customers, daily number check
    | 'whatsapp_media'
    | 'whatsapp_check'
    | 'deliver_webhook';
  payload: Record<string, any>;
  status: string;
  run_at: string;
  attempts: number;
  max_attempts: number;
  /** When the job was first queued (claim_job returns the whole row). */
  created_at?: string;
}

let base = '';
let key = '';

export function initDb(): void {
  base = required('WORKER_SUPABASE_URL').replace(/\/+$/, '');
  key = required('WORKER_SERVICE_ROLE_KEY');
}

/** POST /rest/v1/rpc/{fn} with service_role auth. */
export async function callRpc<T>(fn: string, args: Record<string, any>): Promise<T> {
  const r = await fetch(`${base}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(args),
  });
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    throw new Error(`rpc ${fn} failed (${r.status}): ${t.slice(0, 200)}`);
  }
  return (await r.json().catch(() => null)) as T;
}

/** Oldest due queued job, marked running, null when the queue is empty. */
export async function claimJob(workerId: string): Promise<Job | null> {
  const job = await callRpc<Job | null>('claim_job', { worker_id: workerId });
  // PostgREST surfaces an empty claim as a truthy null-shaped object, not
  // JSON null. Without this guard the loop treats "nothing" as a job,
  // dispatch throws, complete no-ops, and it spins at ~3 iterations/sec.
  if (!job || (job as Job).id == null) return null;
  return job as Job;
}

/** ok=true → done; else requeue with backoff, or dead when attempts run out. */
export function completeJob(jobId: number, ok: boolean, error?: string): Promise<void> {
  return callRpc<void>('complete_job', { job_id: jobId, ok, err: error ?? null });
}

/** Return a running job to the queue at a chosen time without burning an
 *  attempt, the daily-limit Gate B parks a job until its window reopens. */
export function deferJob(jobId: number, runAt: string): Promise<void> {
  return callRpc<void>('defer_job', { p_job_id: jobId, p_run_at: runAt });
}

/** Remaining posts this channel may send in its rolling 24h window
 *  (provider's cap minus already-sent; <= 0 means full). */
export function channelDailyRemaining(channelId: string, provider: string): Promise<number> {
  return callRpc<number>('channel_daily_remaining', {
    p_channel_id: channelId,
    p_provider: provider,
  });
}

/** When the channel's 24h window next frees up (oldest send + 24h), or null. */
export function channelDailyNextSlot(channelId: string): Promise<string | null> {
  return callRpc<string | null>('channel_daily_next_slot', { p_channel_id: channelId });
}

export interface PublishSlot {
  allowed: boolean;
  limit?: number;
  remaining?: number;
  reset_at?: string;
  retry_after_seconds?: number;
}

/** Atomically reserve one slot in the channel's rolling hourly posting cap. */
export function claimPublishSlot(targetId: string): Promise<PublishSlot> {
  return callRpc<PublishSlot>('claim_publish_slot', { p_target_id: targetId });
}

/** Read one secret's plaintext (ids from get_publish_bundle). */
export function readSecret(secretId: string): Promise<string | null> {
  return callRpc<string | null>('vault_read_secret', { secret_id: secretId });
}

/** Replace a secret's value in place (rotation keeps the same id). */
export function updateSecret(secretId: string, secret: string): Promise<void> {
  return callRpc<void>('vault_update_secret', { secret_id: secretId, secret });
}

/** Fetch the publish bundle for one target, null when unknown. */
export function getPublishBundle(targetId: string): Promise<any | null> {
  return callRpc<any | null>('get_publish_bundle', { target_id: targetId });
}

/* ------------------------------ send_invite ------------------------------ */

export interface InviteRow {
  id: string;
  email: string;
  token: string;
  expires_at: string;
  accepted_at: string | null;
}

/** Raw REST helper (service_role bypasses RLS, callers own authorization). */
export async function rest<T>(path: string, init?: any): Promise<T> {
  const r = await fetch(`${base}${path}`, {
    ...(init ?? {}),
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      ...((init as any)?.headers ?? {}),
    },
  });
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    throw new Error(`rest ${path} failed (${r.status}): ${t.slice(0, 200)}`);
  }
  return (await r.json().catch(() => null)) as T;
}

/**
 * POST to an edge function as the worker (p203 inbox-copilot). The bearer is
 * INBOX_COPILOT_TOKEN when set, else the service role key; the function
 * accepts either. Returns the JSON body whatever the status, null on a
 * network error, so callers decide what a failure means.
 */
export async function callFunction<T>(name: string, body: unknown, timeoutMs = 90_000): Promise<T | null> {
  const token = env('INBOX_COPILOT_TOKEN') || key;
  try {
    const r = await fetch(`${base}/functions/v1/${name}`, {
      method: 'POST',
      headers: { apikey: key, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return (await r.json().catch(() => null)) as T | null;
  } catch {
    return null;
  }
}

/** Invite row for the retry loop, null when deleted. */
export async function getInvite(inviteId: string): Promise<InviteRow | null> {
  const rows = await rest<InviteRow[]>(
    `/rest/v1/invites?id=eq.${encodeURIComponent(inviteId)}&select=id,email,token,expires_at,accepted_at`,
  );
  return rows?.[0] ?? null;
}

/* ----------------------------- cleanup_media ----------------------------- */

export interface MediaAssetRow {
  id: string;
  workspace_id: string;
  storage_path: string;
  thumb_path: string | null;
  status: string;
  pinned: boolean;
  storage_backend: string;
}

/** Media row for cleanup/delete flows, null when already deleted. */
export async function getMediaAsset(mediaId: string): Promise<MediaAssetRow | null> {
  const rows = await rest<MediaAssetRow[]>(
    `/rest/v1/media_assets?id=eq.${encodeURIComponent(mediaId)}&select=id,workspace_id,storage_path,thumb_path,status,pinned,storage_backend`,
  );
  return rows?.[0] ?? null;
}

/** Delete one media row; post_media links cascade, the post itself survives. */
export async function deleteMediaAsset(mediaId: string): Promise<void> {
  await rest<unknown>(`/rest/v1/media_assets?id=eq.${encodeURIComponent(mediaId)}`, {
    method: 'DELETE',
  });
}

function siteUrl(): string {
  return env('WORKER_SITE_URL', 'http://localhost:3000').replace(/\/+$/, '');
}

/** Re-send an invite email (GoTrue admin invite is idempotent per email). */
export async function resendInviteEmail(invite: InviteRow): Promise<void> {
  await rest<unknown>('/auth/v1/admin/invite', {
    method: 'POST',
    body: JSON.stringify({
      email: invite.email,
      data: { invite_id: invite.id },
      redirect_to: `${siteUrl()}/invite/${invite.token}`,
    }),
  });
  await rest<unknown>(`/rest/v1/invites?id=eq.${encodeURIComponent(invite.id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ emailed_at: new Date().toISOString() }),
  });
}

/** Record the created remote object without settling the target, so a retry
 *  completes an already-published target instead of posting it twice. */
export function markTargetProgress(targetId: string, remoteId: string, remoteUrl: string): Promise<void> {
  return callRpc<void>('mark_target_progress', {
    target_id: targetId,
    remote_id: remoteId,
    remote_url: remoteUrl,
  });
}

/** Terminal states on post_targets (cron only enqueues 'queued'). */
export function markTargetSent(targetId: string, remoteId: string, remoteUrl: string): Promise<void> {
  return callRpc<void>('mark_target_sent', {
    target_id: targetId,
    remote_id: remoteId,
    remote_url: remoteUrl,
  });
}

/** One-tap channels: the time has come, the person posts it (p349). */
export function markTargetReady(targetId: string): Promise<boolean> {
  return callRpc<boolean>('mark_target_ready', { p_target: targetId });
}

export function markTargetFailed(targetId: string, err: string): Promise<void> {
  return callRpc<void>('mark_target_failed', { target_id: targetId, err });
}

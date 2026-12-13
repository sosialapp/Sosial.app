/**
 * Job dispatch by kind. Handlers are stubs in this scaffold, each one gets
 * its real implementation (ported publisher adapters, refresh logic,
 * analytics snapshots) in the next slice. A stub throws, which routes the
 * job to backoff/dead-letter via complete_job, never a silent success.
 */
import type { Job } from './db';
import {
  getPublishBundle,
  markTargetSent,
  markTargetFailed,
  getInvite,
  rest,
  resendInviteEmail,
  deferJob,
  channelDailyRemaining,
  channelDailyNextSlot,
  getMediaAsset,
  deleteMediaAsset,
} from './db';
import { storageRemove, storageHeadSize } from './rest';
import { assertMediaAllowed } from './mediaLimits';
import { publishBlueskyTarget, blueskyPostUrl } from './bsky';
import { publishThreadsTarget } from './threads';
import { publishXTarget } from './x';
import { publishYouTubeTarget } from './youtube';
import { publishTikTokTarget } from './tiktok';
import { publishFacebookTarget, publishInstagramTarget } from './meta';
import { publishMastodonTarget } from './mastodon';
import { publishLinkedInTarget } from './linkedin';
import { publishPinterestTarget } from './pinterest';
import { publishTelegramTarget } from './telegram';
import { publishDiscordTarget } from './discord';
import { publishWordPressTarget } from './wordpress';
import { publishDevtoTarget } from './devto';
import { publishHashnodeTarget } from './hashnode';
import { publishGhostTarget } from './ghost';
import { publishVkTarget } from './vk';
import { publishGmbTarget } from './gmb';
import { syncWorkspaceAvatars } from './avatars';
import { verifyIdentities } from './identity';
import { refreshChannelToken } from './refresh';
import { ensureMetaWebhook } from './metaSubscribe';
import { sendPushBroadcast, sendPushToUser } from './push';
import { composeResultPush, type ResultKind, type ResultNote } from './pushResults';
import { snapshotChannel, snapshotChannelFollowers } from './stats';
import { snapshotOwnPosts } from './ownPosts';
import { handleDeletePostTarget } from './remoteDelete';
import {
  handleSyncInbox,
  handleSyncComments,
  handleSendMessage,
  handleReplyComment,
  handleModerateComment,
} from './sync';
import { handleAutoReply } from './autoReply';
import { handleLearnBank } from './bankLearn';
import { RateLimited } from './adapters/http';
import { restPatch } from './rest';
import { holdMetaApp, metaAppHeldUntil, runTracked } from './usage';
import { isMetaAppLimit, META_PROVIDERS, publishErrorKind, RATE_GIVE_UP_MS, RATE_WAIT_MS } from './publishErrors';
import { info, debug, warn } from './logger';

function notPorted(kind: string): Error {
  return new Error(`job kind '${kind}' not ported yet, see apps/worker/README.md`);
}

/** Private bucket holding post media bytes (p5_media_storage). */
const MEDIA_BUCKET = 'post-media';

async function handlePublishTarget(job: Job): Promise<void> {
  const targetId = String(job.payload?.post_target_id ?? '');
  if (!targetId) throw new Error(`job ${job.id}: missing post_target_id`);
  debug(`publish_target ${targetId} (job ${job.id})`);
  const bundle = await getPublishBundle(targetId);
  if (!bundle) throw new Error(`target ${targetId} not found, nothing to publish`);
  const status = String(bundle?.target?.status ?? '');
  // Terminal states never re-fire: sent = idempotent success (cron only
  // enqueues 'queued', so reaching here sent means a retry after success).
  if (status === 'sent') {
    debug(`target ${targetId} already sent, skipping`);
    return;
  }
  if (status !== 'queued' && status !== 'publishing') {
    // Anything else is terminal or not-yet-actionable (failed, skipped,
    // pending, needs_approval). There is nothing to publish, and throwing
    // would only burn retries on a target the sweep already settled.
    debug(`target ${targetId} in status '${status}', nothing to publish`);
    return;
  }
  const provider = String(bundle?.target?.provider ?? '');
  const channelId = String(bundle?.channel?.id ?? '');

  // Idempotent completion: a previous attempt already created the remote post
  // and recorded it (mark_target_progress, or a job that died after posting).
  // Settle the target instead of publishing a duplicate. Threads are excluded
  // because they resume a possibly-partial thread in their own adapter.
  const storedRemoteId = String(bundle?.target?.remote_id ?? '');
  if (storedRemoteId && provider !== 'threads') {
    info(`target ${targetId} already published (${storedRemoteId}), settling without re-posting`);
    await markTargetSent(targetId, storedRemoteId, String(bundle?.target?.remote_url ?? ''));
    return;
  }

  // Gate B, daily anti-abuse guard. The provider caps posts per rolling 24h;
  // if this channel's window is full, park the job (no attempt burned) until
  // the oldest send ages out, so the post is delayed, never lost or throttled.
  if (channelId) {
    const remaining = await channelDailyRemaining(channelId, provider);
    if (remaining <= 0) {
      const nextSlot = await channelDailyNextSlot(channelId);
      const runAt = nextSlot && new Date(nextSlot).getTime() > Date.now()
        ? nextSlot
        : new Date(Date.now() + 60_000).toISOString();
      info(`target ${targetId} deferred, ${provider} daily window full (job ${job.id}, run_at ${runAt})`);
      await deferJob(job.id, runAt);
      return;
    }
  }

  try {
    // Publish-time ruleset: this target's provider must be able to take the
    // attached media (≤1 GB video everywhere but YouTube; YouTube ≤10 GB and
    // ≤4 h; images ≤10 MB). A broken rule fails THIS target with a clear
    // reason, other targets on the post still publish.
    const media = (bundle?.media ?? []) as {
      kind: string;
      storage_path: string;
      byte_size: number | null;
      duration_ms: number | null;
    }[];
    if (media.length) {
      await assertMediaAllowed(provider, media, (m) =>
        m.kind === 'image' ? storageHeadSize(MEDIA_BUCKET, m.storage_path) : Promise.resolve(null),
      );
    }
    if (provider === 'bluesky') {
      const uri = await publishBlueskyTarget(bundle);
      const did = String(bundle?.channel?.external_id ?? '');
      await markTargetSent(targetId, uri, blueskyPostUrl(uri, did));
      debug(`target ${targetId} sent → ${uri}`);
      return;
    }
    if (provider === 'threads') {
      const { remoteId, remoteUrl } = await publishThreadsTarget(bundle);
      await markTargetSent(targetId, remoteId, remoteUrl);
      debug(`target ${targetId} sent → ${remoteId}`);
      return;
    }
    if (provider === 'x') {
      const { tweetId, tweetUrl } = await publishXTarget(bundle);
      await markTargetSent(targetId, tweetId, tweetUrl);
      debug(`target ${targetId} sent → ${tweetId}`);
      return;
    }
    if (provider === 'tiktok') {
      const { publishId } = await publishTikTokTarget(bundle);
      await markTargetSent(targetId, publishId, '');
      debug(`target ${targetId} sent → ${publishId}`);
      return;
    }
    if (provider === 'youtube') {
      const { videoId, videoUrl } = await publishYouTubeTarget(bundle);
      await markTargetSent(targetId, videoId, videoUrl);
      debug(`target ${targetId} sent → ${videoId}`);
      return;
    }
    if (provider === 'facebook') {
      const { remoteId, remoteUrl } = await publishFacebookTarget(bundle);
      await markTargetSent(targetId, remoteId, remoteUrl);
      debug(`target ${targetId} sent → ${remoteId}`);
      return;
    }
    if (provider === 'instagram') {
      const { remoteId, remoteUrl } = await publishInstagramTarget(bundle);
      await markTargetSent(targetId, remoteId, remoteUrl);
      debug(`target ${targetId} sent → ${remoteId}`);
      return;
    }
    if (provider === 'mastodon') {
      const { remoteId, remoteUrl } = await publishMastodonTarget(bundle);
      await markTargetSent(targetId, remoteId, remoteUrl);
      debug(`target ${targetId} sent → ${remoteId}`);
      return;
    }
    if (provider === 'linkedin') {
      const { remoteId, remoteUrl } = await publishLinkedInTarget(bundle);
      await markTargetSent(targetId, remoteId, remoteUrl);
      debug(`target ${targetId} sent → ${remoteId}`);
      return;
    }
    if (provider === 'pinterest') {
      const { remoteId, remoteUrl } = await publishPinterestTarget(bundle);
      await markTargetSent(targetId, remoteId, remoteUrl);
      debug(`target ${targetId} sent → ${remoteId}`);
      return;
    }
    if (provider === 'telegram') {
      const { remoteId, remoteUrl } = await publishTelegramTarget(bundle);
      await markTargetSent(targetId, remoteId, remoteUrl);
      debug(`target ${targetId} sent → ${remoteId}`);
      return;
    }
    if (provider === 'discord') {
      const { remoteId, remoteUrl } = await publishDiscordTarget(bundle);
      await markTargetSent(targetId, remoteId, remoteUrl);
      debug(`target ${targetId} sent → ${remoteId}`);
      return;
    }
    if (provider === 'wordpress') {
      const { remoteId, remoteUrl } = await publishWordPressTarget(bundle);
      await markTargetSent(targetId, remoteId, remoteUrl);
      debug(`target ${targetId} sent → ${remoteId}`);
      return;
    }
    if (provider === 'devto') {
      const { remoteId, remoteUrl } = await publishDevtoTarget(bundle);
      await markTargetSent(targetId, remoteId, remoteUrl);
      debug(`target ${targetId} sent → ${remoteId}`);
      return;
    }
    if (provider === 'hashnode') {
      const { remoteId, remoteUrl } = await publishHashnodeTarget(bundle);
      await markTargetSent(targetId, remoteId, remoteUrl);
      debug(`target ${targetId} sent → ${remoteId}`);
      return;
    }
    if (provider === 'ghost') {
      const { remoteId, remoteUrl } = await publishGhostTarget(bundle);
      await markTargetSent(targetId, remoteId, remoteUrl);
      debug(`target ${targetId} sent → ${remoteId}`);
      return;
    }
    if (provider === 'vk') {
      const { remoteId, remoteUrl } = await publishVkTarget(bundle);
      await markTargetSent(targetId, remoteId, remoteUrl);
      debug(`target ${targetId} sent → ${remoteId}`);
      return;
    }
    if (provider === 'gmb') {
      const { remoteId, remoteUrl } = await publishGmbTarget(bundle);
      await markTargetSent(targetId, remoteId, remoteUrl);
      debug(`target ${targetId} sent → ${remoteId}`);
      return;
    }
    throw notPorted(`publish_target:${provider}`);
  } catch (e: any) {
    const message = String(e?.message ?? e ?? 'publish failed').slice(0, 500);
    const kind = publishErrorKind(message);

    if (kind === 'rate') {
      // Throttled: wait the window out without using an attempt, and stop
      // Meta background reads from eating the app budget meanwhile.
      if (META_PROVIDERS.has(provider) && isMetaAppLimit(message)) holdMetaApp(Date.now() + 60 * 60_000);
      const firstTry = job.created_at ? Date.parse(job.created_at) : NaN;
      if (Number.isFinite(firstTry) && Date.now() - firstTry < RATE_GIVE_UP_MS) {
        const runAt = new Date(Date.now() + RATE_WAIT_MS).toISOString();
        await noteTargetError(targetId, `${message} (retrying at ${runAt})`);
        info(`target ${targetId} ${provider} rate limited, retrying at ${runAt} (job ${job.id})`);
        await deferJob(job.id, runAt);
        return;
      }
      // Waited long enough: fall through to the normal retries, then failure.
    }

    if (kind === 'permanent') {
      // Not worth retrying: fail the target now with the platform's reason.
      try {
        await markTargetFailed(targetId, message);
      } catch {}
      throw e;
    }

    // Transient (or a rate limit that outlasted the wait): leave the target
    // queued so complete_job retries with backoff; it marks the target failed
    // with this message only when the attempts run out.
    await noteTargetError(targetId, message);
    throw e;
  }
}

/** Keep the latest error on a target that is still being retried (best-effort). */
async function noteTargetError(targetId: string, message: string): Promise<void> {
  try {
    await restPatch('post_targets', targetId, { last_error: message.slice(0, 500) });
  } catch {}
}

async function handleRefreshToken(job: Job): Promise<void> {
  const channelId = String(job.payload?.channel_id ?? '');
  if (!channelId) throw new Error(`job ${job.id}: missing channel_id`);
  debug(`refresh_token channel ${channelId} (job ${job.id})`);
  const outcome = await refreshChannelToken(channelId);
  debug(`refresh_token channel ${channelId}: ${outcome} (job ${job.id})`);
}

async function handleMetaSubscribe(job: Job): Promise<void> {
  const channelId = String(job.payload?.channel_id ?? '');
  if (!channelId) throw new Error(`job ${job.id}: missing channel_id`);
  const outcome = await ensureMetaWebhook(channelId);
  debug(`meta_subscribe channel ${channelId}: ${outcome} (job ${job.id})`);
}

async function handleSnapshotAnalytics(job: Job): Promise<void> {
  const channelId = String(job.payload?.channel_id ?? '');
  if (!channelId) throw new Error(`job ${job.id}: missing channel_id`);
  if (job.payload?.followers_only) {
    const { ok, skipped } = await snapshotChannelFollowers(channelId);
    debug(`snapshot_analytics followers ${channelId}: ${ok ? 'saved' : skipped ?? 'failed'} (job ${job.id})`);
    return;
  }
  debug(`snapshot_analytics channel ${channelId} (job ${job.id})`);
  // The account's own recent posts (made in Sosial or directly on the
  // platform) first: it never throws, so a failing per-post read below can't
  // keep it from running.
  const own = await snapshotOwnPosts(channelId);
  debug(`snapshot_analytics own posts ${channelId}: ${own.skipped ?? `${own.saved} saved`}`);
  const { updated, failed, skipped } = await snapshotChannel(channelId, own.fresh);
  if (skipped) debug(`snapshot_analytics channel ${channelId}: skipped (${skipped})`);
  else debug(`snapshot_analytics channel ${channelId}: ${updated} updated, ${failed} failed`);
}

async function handleSyncAvatars(job: Job): Promise<void> {
  const workspaceId = job.payload?.workspace_id ? String(job.payload.workspace_id) : undefined;
  debug(`sync_avatars workspace ${workspaceId ?? '(all)'} (job ${job.id})`);
  const { checked, saved, failed } = await syncWorkspaceAvatars(workspaceId);
  debug(`sync_avatars done: ${checked} checked, ${saved} saved, ${failed.length} failed`);
  // Then who each account really is, for the link page verified-owner badge (p193).
  const ids = await verifyIdentities(workspaceId);
  debug(`verify_identities done: ${ids.checked} checked, ${ids.saved} saved, ${ids.failed.length} failed`);
}

async function handleSendPush(job: Job): Promise<void> {
  const title = String(job.payload?.title ?? '').trim();
  const body = String(job.payload?.body ?? '').trim();
  if (!title || !body) throw new Error(`job ${job.id}: send_push needs title + body`);
  const platforms = Array.isArray(job.payload?.platforms)
    ? (job.payload.platforms as unknown[]).filter((p): p is string => typeof p === 'string')
    : undefined;
  debug(
    `send_push "${title.slice(0, 60)}" (job ${job.id})` +
      (platforms ? ` -> ${platforms.join(',')}` : ' (all devices)'),
  );
  await sendPushBroadcast(title, body, platforms);
}

/**
 * Phone push for a result: a post went out, a channel failed, or a login
 * needs reconnecting. Queued by the notifications trigger (p136) after a short
 * delay so a burst of channels folds into one message. Failures and reconnects
 * always push; "published" respects the user's Post alerts switch.
 */
async function handlePushUser(job: Job): Promise<void> {
  const userId = String(job.payload?.user_id ?? '');
  const kind = String(job.payload?.kind ?? '') as ResultKind;
  const postId = job.payload?.post_id ? String(job.payload.post_id) : '';
  const noteId = job.payload?.notification_id ? String(job.payload.notification_id) : '';
  if (!userId || !['target_sent', 'target_failed', 'channel_expired', 'channel_expiring', 'ticket_reply'].includes(kind)) {
    throw new Error(`job ${job.id}: push_user needs user_id and a result kind`);
  }
  if (kind === 'target_sent') {
    const prof = await rest<{ notif_posts: boolean }[]>(
      `/rest/v1/profiles?select=notif_posts&id=eq.${encodeURIComponent(userId)}&limit=1`,
    );
    if (prof?.[0]?.notif_posts === false) {
      debug(`push_user ${kind} skipped: post alerts are off (job ${job.id})`);
      return;
    }
  }
  const since = new Date(Date.now() - 15 * 60_000).toISOString();
  const notes = await rest<(ResultNote & { href: string | null })[]>(
    postId
      ? `/rest/v1/notifications?select=title,body,href&user_id=eq.${encodeURIComponent(userId)}&post_id=eq.${encodeURIComponent(postId)}` +
          `&kind=eq.${kind}&created_at=gte.${encodeURIComponent(since)}&order=created_at.asc`
      : `/rest/v1/notifications?select=title,body,href&id=eq.${encodeURIComponent(noteId)}&limit=1`,
  );
  const msg = composeResultPush(kind, notes ?? []);
  if (!msg) return;
  const r = await sendPushToUser(userId, {
    ...msg,
    urgent: kind !== 'target_sent',
    data: { kind, postId: postId || undefined, href: notes?.[notes.length - 1]?.href ?? undefined },
  });
  debug(`push_user ${kind}: ${r.sent}/${r.devices} devices (job ${job.id})`);
}

async function handleCleanupMedia(job: Job): Promise<void> {
  const mediaId = String(job.payload?.media_id ?? '');
  if (!mediaId) throw new Error(`job ${job.id}: missing media_id`);
  debug(`cleanup_media ${mediaId} (job ${job.id})`);
  const asset = await getMediaAsset(mediaId);
  // Already swept (or deleted by hand): the object is the thing that matters,
  // and there is no path to it any more. Idempotent success.
  if (!asset) {
    debug(`media ${mediaId} already gone`);
    return;
  }
  // Media is retained permanently, this kind only runs for an explicit user
  // delete or an abandoned/failed upload. Objects are R2 (`storage_backend`
  // 'r2'/'both') or the legacy Supabase bucket; storageRemove routes by path.
  // Object first, then the row: a crash between the two leaves an orphan row
  // the next sweep re-enqueues, never an orphan object with no way to find it.
  if (asset.storage_path) await storageRemove(MEDIA_BUCKET, asset.storage_path);
  await deleteMediaAsset(mediaId);
  debug(`media ${mediaId} deleted, object + row removed`);
}

async function handleSendInvite(job: Job): Promise<void> {
  const inviteId = String(job.payload?.invite_id ?? '');
  if (!inviteId) throw new Error(`job ${job.id}: missing invite_id`);
  const inv = await getInvite(inviteId);
  // Terminal states complete the job: deleted, accepted, or expired invites
  // need no email. Anything live gets a real re-send (GoTrue invite is
  // idempotent per email), so Edge-side mail failures heal here.
  if (!inv) {
    debug(`invite ${inviteId} gone, nothing to do`);
    return;
  }
  if (inv.accepted_at) {
    debug(`invite ${inviteId} already accepted`);
    return;
  }
  if (Date.now() > new Date(inv.expires_at).getTime()) {
    debug(`invite ${inviteId} expired`);
    return;
  }
  try {
    await resendInviteEmail(inv);
  } catch (e) {
    // Already on Sosial: GoTrue will never email an existing user, the
    // invite link goes out through the inviter instead. Complete the job;
    // retrying could never succeed.
    if (/already (been )?registered|already exists/i.test(e instanceof Error ? e.message : String(e))) {
      debug(`invite ${inviteId} already registered, link handoff, no retry`);
      return;
    }
    throw e;
  }
  debug(`invite ${inviteId} resent to ${inv.email}`);
}

/**
 * Background reads (analytics, comment and DM sweeps) run with usage
 * tracking (usage.ts). When a platform says a window is nearly full or
 * answers 429, the channel's background reads pause until it resets
 * (api_backoff_until, which the schedulers also skip), and a rate-limited
 * job completes instead of retrying: a retry only spends more of the same
 * window. Publishing and user replies are never tracked or held.
 */
async function tracked(job: Job, run: (job: Job) => Promise<void>): Promise<void> {
  const channelId = String(job.payload?.channel_id ?? '');
  // Meta's app-wide limit is near or hit: Meta background reads wait, so
  // publishing keeps the budget. Other providers carry on.
  const appHeld = metaAppHeldUntil();
  if (appHeld && channelId) {
    const rows = await rest<{ provider: string }[]>(
      `/rest/v1/connected_channels?id=eq.${encodeURIComponent(channelId)}&select=provider`,
    ).catch(() => null);
    if (rows?.[0] && META_PROVIDERS.has(rows[0].provider)) {
      debug(`${job.kind} channel ${channelId}: Meta app limit, background read skipped until ${new Date(appHeld).toISOString()}`);
      return;
    }
  }
  const { tracker, error } = await runTracked(() => run(job));
  if (channelId && tracker.until !== null) {
    const until = new Date(tracker.until).toISOString();
    info(`${job.kind} channel ${channelId}: ${tracker.reason}, background reads paused until ${until}`);
    try {
      await restPatch('connected_channels', channelId, { api_backoff_until: until });
    } catch (e: any) {
      warn(`${job.kind} channel ${channelId}: could not save API backoff (${String(e?.message ?? e).slice(0, 120)})`);
    }
  }
  if (error === undefined) return;
  if (tracker.limited || error instanceof RateLimited) {
    debug(`${job.kind} channel ${channelId}: rate limited, not retrying (job ${job.id})`);
    return;
  }
  throw error;
}

export async function dispatch(job: Job): Promise<void> {
  switch (job.kind) {
    case 'publish_target': return handlePublishTarget(job);
    case 'refresh_token': return handleRefreshToken(job);
    case 'meta_subscribe': return handleMetaSubscribe(job);
    case 'snapshot_analytics': return tracked(job, handleSnapshotAnalytics);
    case 'cleanup_media': return handleCleanupMedia(job);
    case 'send_invite': return handleSendInvite(job);
    case 'sync_avatars': return handleSyncAvatars(job);
    case 'send_push': return handleSendPush(job);
    case 'delete_post_target': return handleDeletePostTarget(job);
    case 'sync_inbox': return tracked(job, handleSyncInbox);
    case 'sync_comments': return tracked(job, handleSyncComments);
    case 'send_message': return handleSendMessage(job);
    case 'reply_comment': return handleReplyComment(job);
    case 'moderate_comment': return handleModerateComment(job);
    case 'auto_reply': return handleAutoReply(job);
    case 'push_user': return handlePushUser(job);
    case 'learn_bank': return handleLearnBank(job);
    default: throw new Error(`unknown job kind '${String((job as any)?.kind)}' (job ${job.id})`);
  }
}

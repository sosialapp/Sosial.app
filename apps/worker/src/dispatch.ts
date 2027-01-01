/**
 * Job dispatch by kind. Handlers are stubs in this scaffold, each one gets
 * its real implementation (ported publisher adapters, refresh logic,
 * analytics snapshots) in the next slice. A stub throws, which routes the
 * job to backoff/dead-letter via complete_job, never a silent success.
 */
import type { Job } from './db';
import {
  getPublishBundle,
  markTargetReady,
  markTargetSent,
  markTargetFailed,
  getInvite,
  rest,
  resendInviteEmail,
  deferJob,
  channelDailyRemaining,
  channelDailyNextSlot,
  claimPublishSlot,
  getMediaAsset,
  deleteMediaAsset,
} from './db';
import { storageRemove, storageHeadSize } from './rest';
import { assertMediaAllowed } from './mediaLimits';
import { fitImagesForTarget, removeFitted } from './fitImages';
import { publishBlueskyTarget, blueskyPostUrl } from './bsky';
import { publishThreadsTarget } from './threads';
import { publishXTarget, XThreadStopped } from './x';
import { chargeXPost, keepXThreadCharge } from './xCredits';
import { publishYouTubeTarget } from './youtube';
import { publishTikTokTarget } from './tiktok';
import { publishTikTokBusinessTarget } from './tiktokBusinessPublish';
import { isShopPost, publishShopPost, shopRunOf, ShopWait } from './tiktokShopPublish';
import { ShopPostError } from './tiktokShop';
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
import { checkRefusedLogin, refreshChannelToken } from './refresh';
import { ensureMetaWebhook } from './metaSubscribe';
import { sendPushBroadcast, sendPushToUser } from './push';
import { composeResultPush, type ResultKind, type ResultNote } from './pushResults';
import { snapshotChannel, snapshotChannelFollowers } from './stats';
import { snapshotOwnPosts } from './ownPosts';
import { handleDeleteChannelPost, handleDeletePostTarget } from './remoteDelete';
import {
  handleSyncInbox,
  handleSyncComments,
  handleSendMessage,
  handleReplyComment,
  handleSendPrivateReply,
  handleStartConversation,
  handleSyncMentions,
  sweepMentions,
  handleModerateComment,
} from './sync';
import { handleAutoReply } from './autoReply';
import { handleZapChatPost, handleZapDaily, handleZapReport } from './zap';
import { handleLearnBank } from './bankLearn';
import { handleCleanupFiles } from './cleanupFiles';
import { handleWhatsappAuto, handleWhatsappCheck, handleWhatsappMedia } from './whatsapp';
import { handleWhatsappCampaign } from './whatsappCampaign';
import { handleSyncShopOrders } from './tiktokShopOrders';
import { handleSyncCrmShop } from './crmShops';
import { handleDeliverWebhook } from './webhooks';
import { RateLimited } from './adapters/http';
import { restPatch } from './rest';
import { recordTagResult, textOnlyTags, type TagResult } from './tags';
import { holdMetaApp, metaAppHeldUntil, runTracked } from './usage';
import { youtubeBudget } from './youtubeQuota';
import { handleYoutubeRefresh } from './youtubeRefresh';
import { isMetaAppLimit, META_PROVIDERS, publishErrorKind, RATE_GIVE_UP_MS, RATE_WAIT_MS } from './publishErrors';
import { info, debug, warn } from './logger';

function notPorted(kind: string): Error {
  return new Error(`job kind '${kind}' not ported yet, see apps/worker/README.md`);
}

/** Private bucket holding post media bytes (p5_media_storage). */
const MEDIA_BUCKET = 'post-media';

/**
 * PAYG API per-target media: `options.mediaPositions` lists the post media
 * positions this target should publish, in its own order. Rewrite the
 * bundle's media as a dense 0..n list so every publisher stays unchanged.
 */
function targetMediaBundle(bundle: any): any {
  const order = bundle?.target?.options?.mediaPositions;
  if (!Array.isArray(order)) return bundle;
  const byPosition = new Map<number, any>((bundle.media ?? []).map((m: any) => [Number(m.position), m]));
  const media: any[] = [];
  for (let i = 0; i < order.length; i++) {
    const found = byPosition.get(Number(order[i]));
    if (found) media.push({ ...found, position: i });
  }
  return { ...bundle, media };
}

/** Networks with no posting API: Sosial reminds, the person posts (p349). */
const ONE_TAP_PROVIDERS = new Set(['substack']);

async function handlePublishTarget(job: Job): Promise<void> {
  const targetId = String(job.payload?.post_target_id ?? '');
  if (!targetId) throw new Error(`job ${job.id}: missing post_target_id`);
  debug(`publish_target ${targetId} (job ${job.id})`);
  const rawBundle = await getPublishBundle(targetId);
  if (!rawBundle) throw new Error(`target ${targetId} not found, nothing to publish`);
  let bundle = targetMediaBundle(rawBundle);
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

  // A queued or scheduled post created by someone who has since left or been
  // removed must not publish in the team's name. The workspace owner always
  // passes; an old key with no maker was attributed to the owner on creation.
  const postCreatedBy = String(bundle?.post?.created_by ?? '').trim();
  const workspaceOwner = String(bundle?.workspace?.owner_id ?? '').trim();
  const postWorkspaceId = String(bundle?.post?.workspace_id ?? '').trim();
  if (postCreatedBy && postWorkspaceId && postCreatedBy !== workspaceOwner) {
    let memberRows: { status?: string }[];
    try {
      memberRows = await rest<{ status?: string }[]>(
        `/rest/v1/workspace_members?workspace_id=eq.${encodeURIComponent(postWorkspaceId)}&user_id=eq.${encodeURIComponent(postCreatedBy)}&status=eq.active&select=status&limit=1`,
      );
    } catch (e) {
      throw new Error(`Could not verify the post creator's team membership: ${e instanceof Error ? e.message : 'database error'}`);
    }
    if (!memberRows?.[0]) {
      info(`target ${targetId} failed, creator ${postCreatedBy} is no longer an active member of ${postWorkspaceId}`);
      await markTargetFailed(
        targetId,
        'The person who created this post is no longer a member of this team, so it was not published. Ask an owner or admin to create a new post.',
      );
      return;
    }
  }

  // Gate B, daily anti-abuse guard. The provider caps posts per rolling 24h;
  // if this channel's window is full, park the job (no attempt burned) until
  // the oldest send ages out, so the post is delayed, never lost or throttled.
  if (channelId) {
    // A paused account (over the plan's channel limit, or switched off) keeps
    // its tokens but cannot post. Wait up to 6 hours for it to come back, then
    // fail where the user sees it: weeks of old posts must never go out at
    // once when the channel is switched on again.
    const chRows = await rest<{ status?: string }[]>(
      `/rest/v1/connected_channels?id=eq.${encodeURIComponent(channelId)}&select=status`,
    ).catch(() => null);
    if (chRows?.[0]?.status === 'inactive') {
      const due = await rest<{ scheduled_at: string | null; updated_at: string }[]>(
        `/rest/v1/post_targets?id=eq.${encodeURIComponent(targetId)}&select=scheduled_at,updated_at`,
      ).catch(() => null);
      const dueAt = Date.parse(due?.[0]?.scheduled_at ?? due?.[0]?.updated_at ?? '');
      if (dueAt < Date.now() - 6 * 60 * 60_000) {
        info(`target ${targetId} failed, channel stayed inactive (job ${job.id})`);
        await markTargetFailed(targetId, 'This channel is paused, so the post was not published. Turn the channel on in Channels, then retry.');
        return;
      }
      const runAt = new Date(Date.now() + 5 * 60_000).toISOString();
      info(`target ${targetId} deferred, channel is inactive (job ${job.id})`);
      await deferJob(job.id, runAt);
      return;
    }
  }
  // No posting API: the person posts it with one tap. Remind them and stop.
  if (ONE_TAP_PROVIDERS.has(provider)) {
    await markTargetReady(targetId);
    info(`target ${targetId} ready, waiting for the person to post on ${provider} (job ${job.id})`);
    return;
  }
  // A shop post parks between steps: it took its place in both windows on the
  // first run, and waiting for a new one could hold a half-done post for hours.
  const shopPost = isShopPost(provider, bundle?.target?.options);
  if (channelId && !(shopPost && shopRunOf(bundle.target.options, targetId))) {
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
    // Rolling 25 posts per hour per channel, reserved atomically in Postgres
    // so parallel workers cannot exceed it. Over the cap is held, not failed.
    const slot = await claimPublishSlot(targetId);
    if (!slot?.allowed) {
      const resetAt = slot?.reset_at ? new Date(slot.reset_at).getTime() : Number.NaN;
      const runAt = Number.isFinite(resetAt) && resetAt > Date.now()
        ? new Date(resetAt).toISOString()
        : new Date(Date.now() + 60_000).toISOString();
      info(`target ${targetId} deferred, ${provider} hourly window full (job ${job.id}, run_at ${runAt})`);
      await deferJob(job.id, runAt);
      return;
    }
  }

  let fittedScratch: string[] = [];
  try {
    // Images over this network's limit get a smaller JPEG copy first, so any
    // image up to the 5 GB upload ceiling can go anywhere.
    if (bundle?.media?.length) {
      const fitted = await fitImagesForTarget(provider, bundle.media);
      fittedScratch = fitted.scratch;
      if (fitted.scratch.length) bundle = { ...bundle, media: fitted.media };
    }
    // Publish-time ruleset: this target's provider must be able to take the
    // attached media (per-platform video caps in mediaLimits; YouTube ≤10 GB
    // and ≤4 h). A broken rule fails THIS target with a clear reason, other
    // targets on the post still publish.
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
    // Tagged people: the networks that only take `@handle` text get it in the
    // caption here (X, Threads and Telegram link it; YouTube, TikTok,
    // Pinterest and Facebook cannot tag through their APIs). The others
    // resolve their own mention formats inside their publishers.
    const textTags = textOnlyTags(provider, bundle);
    const pub = textTags?.bundle ?? bundle;
    const settle = async (remoteId: string, remoteUrl: string, tagResult?: TagResult): Promise<void> => {
      await recordTagResult(targetId, bundle?.target?.options, tagResult ?? textTags?.result);
      await markTargetSent(targetId, remoteId, remoteUrl);
    };
    if (provider === 'bluesky') {
      const { uri, tagResult: bskyTags } = await publishBlueskyTarget(bundle);
      const did = String(bundle?.channel?.external_id ?? '');
      await settle(uri, blueskyPostUrl(uri, did), bskyTags);
      debug(`target ${targetId} sent → ${uri}`);
      return;
    }
    if (provider === 'threads') {
      const { remoteId, remoteUrl } = await publishThreadsTarget(pub);
      await settle(remoteId, remoteUrl);
      debug(`target ${targetId} sent → ${remoteId}`);
      return;
    }
    if (provider === 'x') {
      // X bills Sosial per post, so it costs credits (p356). The database gives
      // them back when the post fails or is deleted before it went out.
      const paid = await chargeXPost(targetId);
      if (!paid.ok) {
        info(`target ${targetId} not posted to X, no credits or still in trial (job ${job.id})`);
        await markTargetFailed(targetId, paid.message);
        return;
      }
      const { tweetId, tweetUrl } = await publishXTarget(pub);
      await settle(tweetId, tweetUrl);
      debug(`target ${targetId} sent → ${tweetId}`);
      return;
    }
    if (shopPost) {
      const { remoteId, remoteUrl } = await publishShopPost(pub);
      await settle(remoteId, remoteUrl);
      debug(`target ${targetId} sent → ${remoteId}`);
      return;
    }
    if (provider === 'tiktok') {
      const { publishId } = await publishTikTokTarget(pub);
      await settle(publishId, '');
      debug(`target ${targetId} sent → ${publishId}`);
      return;
    }
    if (provider === 'tiktok_business') {
      const { remoteId, remoteUrl } = await publishTikTokBusinessTarget(pub);
      await settle(remoteId, remoteUrl);
      debug(`target ${targetId} sent → ${remoteId}`);
      return;
    }
    if (provider === 'youtube') {
      const { videoId, videoUrl } = await publishYouTubeTarget(pub);
      await settle(videoId, videoUrl);
      debug(`target ${targetId} sent → ${videoId}`);
      return;
    }
    if (provider === 'facebook') {
      const { remoteId, remoteUrl } = await publishFacebookTarget(pub);
      await settle(remoteId, remoteUrl);
      debug(`target ${targetId} sent → ${remoteId}`);
      return;
    }
    if (provider === 'instagram') {
      const { remoteId, remoteUrl, tagResult: ownTags } = await publishInstagramTarget(bundle);
      await settle(remoteId, remoteUrl, ownTags);
      debug(`target ${targetId} sent → ${remoteId}`);
      return;
    }
    if (provider === 'mastodon') {
      const { remoteId, remoteUrl, tagResult: ownTags } = await publishMastodonTarget(bundle);
      await settle(remoteId, remoteUrl, ownTags);
      debug(`target ${targetId} sent → ${remoteId}`);
      return;
    }
    if (provider === 'linkedin') {
      const { remoteId, remoteUrl, tagResult: ownTags } = await publishLinkedInTarget(bundle);
      await settle(remoteId, remoteUrl, ownTags);
      debug(`target ${targetId} sent → ${remoteId}`);
      return;
    }
    if (provider === 'pinterest') {
      const { remoteId, remoteUrl } = await publishPinterestTarget(pub);
      await settle(remoteId, remoteUrl);
      debug(`target ${targetId} sent → ${remoteId}`);
      return;
    }
    if (provider === 'telegram') {
      const { remoteId, remoteUrl } = await publishTelegramTarget(pub);
      await settle(remoteId, remoteUrl);
      debug(`target ${targetId} sent → ${remoteId}`);
      return;
    }
    if (provider === 'discord') {
      const { remoteId, remoteUrl, tagResult: ownTags } = await publishDiscordTarget(bundle);
      await settle(remoteId, remoteUrl, ownTags);
      debug(`target ${targetId} sent → ${remoteId}`);
      return;
    }
    if (provider === 'wordpress') {
      const { remoteId, remoteUrl } = await publishWordPressTarget(bundle);
      await settle(remoteId, remoteUrl);
      debug(`target ${targetId} sent → ${remoteId}`);
      return;
    }
    if (provider === 'devto') {
      const { remoteId, remoteUrl } = await publishDevtoTarget(bundle);
      await settle(remoteId, remoteUrl);
      debug(`target ${targetId} sent → ${remoteId}`);
      return;
    }
    if (provider === 'hashnode') {
      const { remoteId, remoteUrl } = await publishHashnodeTarget(bundle);
      await settle(remoteId, remoteUrl);
      debug(`target ${targetId} sent → ${remoteId}`);
      return;
    }
    if (provider === 'ghost') {
      const { remoteId, remoteUrl } = await publishGhostTarget(bundle);
      await settle(remoteId, remoteUrl);
      debug(`target ${targetId} sent → ${remoteId}`);
      return;
    }
    if (provider === 'vk') {
      const { remoteId, remoteUrl, tagResult: ownTags } = await publishVkTarget(bundle);
      await settle(remoteId, remoteUrl, ownTags);
      debug(`target ${targetId} sent → ${remoteId}`);
      return;
    }
    if (provider === 'gmb') {
      const { remoteId, remoteUrl } = await publishGmbTarget(bundle);
      await settle(remoteId, remoteUrl);
      debug(`target ${targetId} sent → ${remoteId}`);
      return;
    }
    throw notPorted(`publish_target:${provider}`);
  } catch (e: any) {
    if (e instanceof ShopWait) {
      await deferJob(job.id, e.runAt);
      return;
    }
    const message = String(e?.message ?? e ?? 'publish failed').slice(0, 500);
    const kind = e instanceof ShopPostError ? e.kind : e instanceof XThreadStopped ? 'permanent' : publishErrorKind(message);
    if (e instanceof XThreadStopped) await keepXThreadCharge(targetId, e.sent);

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
      await checkRefusedLogin(channelId, provider, message);
      throw e;
    }

    // Transient (or a rate limit that outlasted the wait): leave the target
    // queued so complete_job retries with backoff; it marks the target failed
    // with this message only when the attempts run out.
    await noteTargetError(targetId, message);
    throw e;
  } finally {
    if (fittedScratch.length) await removeFitted(fittedScratch);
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
  const rows = await rest<{ id: string; provider: string }[]>(
    `/rest/v1/connected_channels?id=eq.${encodeURIComponent(channelId)}&select=id,provider`,
  );
  // WhatsApp has chats, not posts or followers.
  if (!rows?.[0] || rows[0].provider === 'whatsapp') return;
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

/** Posts view refresh (p248): just the latest-posts read, no per-post stats. */
async function handleSyncChannelPosts(job: Job): Promise<void> {
  const channelId = String(job.payload?.channel_id ?? '');
  if (!channelId) throw new Error(`job ${job.id}: missing channel_id`);
  const own = await snapshotOwnPosts(channelId);
  debug(`sync_channel_posts ${channelId}: ${own.skipped ?? `${own.saved} saved`} (job ${job.id})`);
}

async function handleSyncAvatars(job: Job): Promise<void> {
  const workspaceId = job.payload?.workspace_id ? String(job.payload.workspace_id) : undefined;
  debug(`sync_avatars workspace ${workspaceId ?? '(all)'} (job ${job.id})`);
  // Set right after connecting: only that account, not the whole workspace.
  const channelId = job.payload?.channel_id ? String(job.payload.channel_id) : undefined;
  const { checked, saved, failed } = await syncWorkspaceAvatars(workspaceId, false, channelId);
  debug(`sync_avatars done: ${checked} checked, ${saved} saved, ${failed.length} failed`);
  // Then who each account really is, for the link page verified-owner badge (p193).
  const ids = await verifyIdentities(workspaceId, channelId);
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
  if (!userId || !['target_sent', 'target_failed', 'target_ready', 'channel_expired', 'channel_expiring', 'ticket_reply', 'zap_waiting', 'zap_report'].includes(kind)) {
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
  // Already posted or skipped while the push waited: nothing left to remind.
  if (kind === 'target_ready' && postId) {
    const waiting = await rest<{ id: string }[]>(
      `/rest/v1/post_targets?select=id&post_id=eq.${encodeURIComponent(postId)}&status=eq.ready&limit=1`,
    );
    if (!waiting?.length) return;
  }
  if (kind === 'zap_waiting') {
    // Zap approvals ride on the comment and message alerts setting.
    const prof = await rest<{ notif_comments: boolean }[]>(
      `/rest/v1/profiles?select=notif_comments&id=eq.${encodeURIComponent(userId)}&limit=1`,
    );
    if (prof?.[0]?.notif_comments === false) {
      debug(`push_user ${kind} skipped: comment alerts are off (job ${job.id})`);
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

async function handleCleanupPaygPost(job: Job): Promise<void> {
  const postId = String(job.payload?.post_id ?? '');
  if (!postId) throw new Error(`job ${job.id}: missing post_id`);
  const mediaRows = await rest<{ media_id: string }[]>(
    `/rest/v1/post_media?post_id=eq.${encodeURIComponent(postId)}&select=media_id`,
  );
  await rest(`/rest/v1/posts?id=eq.${encodeURIComponent(postId)}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ title: '', body: '' }),
  });
  await rest(`/rest/v1/post_targets?post_id=eq.${encodeURIComponent(postId)}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ caption: '' }),
  });
  if (mediaRows?.length) {
    await rest('/rest/v1/job_queue?on_conflict=idempotency_key', {
      method: 'POST',
      headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
      body: JSON.stringify(mediaRows.map((m) => ({
        kind: 'cleanup_media',
        payload: { media_id: m.media_id },
        run_at: new Date().toISOString(),
        idempotency_key: `cleanup_media:${m.media_id}`,
      }))),
    });
  }
  debug(`cleanup_payg_post ${postId}: content scrubbed, media cleanup queued`);
}

async function handleCleanupMedia(job: Job): Promise<void> {
  const tempId = String(job.payload?.api_temp_media_id ?? '');
  if (tempId) {
    const rows = await rest<{ id: string; storage_path: string }[]>(
      `/rest/v1/api_temp_media?id=eq.${encodeURIComponent(tempId)}&select=id,storage_path`,
    );
    const row = rows?.[0];
    if (row?.storage_path) {
      // A post can reuse the temp object directly as a permanent media_assets
      // row (PAYG posts). Keep the object in that case; only clear the temp row.
      const linked = await rest<{ id: string }[]>(
        `/rest/v1/media_assets?storage_path=eq.${encodeURIComponent(row.storage_path)}&select=id&limit=1`,
      );
      if (linked?.length) {
        await rest<unknown>(`/rest/v1/api_temp_media?id=eq.${encodeURIComponent(tempId)}`, { method: 'DELETE' });
        debug(`cleanup_media temp ${tempId}: object kept for media asset ${linked[0].id}`);
        return;
      }
      await storageRemove(MEDIA_BUCKET, row.storage_path);
      await rest<unknown>(`/rest/v1/api_temp_media?id=eq.${encodeURIComponent(tempId)}`, { method: 'DELETE' });
    }
    debug(`cleanup_media temp ${tempId} deleted`);
    return;
  }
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
  if (asset.thumb_path) await storageRemove(MEDIA_BUCKET, asset.thumb_path);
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
  // YouTube's allowance is one pot for every customer (youtubeQuota.ts): sweeps
  // stop at their share, so connecting an account and replying keep working.
  // sync_channel_posts and on_demand are a person pressing refresh.
  const asked = job.payload?.on_demand === true || job.kind === 'sync_channel_posts';
  const ytHeld = youtubeBudget.heldUntil(asked);
  const lookUp = async () =>
    (await rest<{ provider: string; oauth_app_id: string | null }[]>(
      `/rest/v1/connected_channels?id=eq.${encodeURIComponent(channelId)}&select=provider,oauth_app_id`,
    ).catch(() => null))?.[0];
  if ((appHeld || ytHeld) && channelId) {
    const ch = await lookUp();
    if (appHeld && ch && META_PROVIDERS.has(ch.provider)) {
      debug(`${job.kind} channel ${channelId}: Meta app limit, background read skipped until ${new Date(appHeld).toISOString()}`);
      return;
    }
    if (ytHeld && ch?.provider === 'youtube' && !ch.oauth_app_id) {
      debug(`${job.kind} channel ${channelId}: YouTube share for background reads is used up until ${new Date(ytHeld).toISOString()}`);
      return;
    }
  }
  const { tracker, error } = await runTracked(() => run(job));
  // A customer's own Google app has its own allowance, so it never counts here.
  if (channelId && tracker.youtubeUnits && !(await lookUp())?.oauth_app_id) {
    const before = youtubeBudget.heldUntil(false);
    youtubeBudget.spend(tracker.youtubeUnits, tracker.youtubeEmpty);
    const now = youtubeBudget.heldUntil(false);
    if (!before && now) {
      warn(`YouTube: ${tracker.youtubeEmpty ? 'the daily allowance is used up' : 'background reads used their share of the daily allowance'}, sweeps wait until ${new Date(now).toISOString()}`);
    }
  }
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
    case 'cleanup_files': return handleCleanupFiles(job);
    case 'whatsapp_media': return handleWhatsappMedia(job);
    case 'whatsapp_check': return handleWhatsappCheck(job);
    case 'whatsapp_campaign': return handleWhatsappCampaign(job);
    case 'cleanup_payg_post': return handleCleanupPaygPost(job);
    case 'deliver_webhook': return handleDeliverWebhook(job);
    case 'send_invite': return handleSendInvite(job);
    case 'sync_avatars': return handleSyncAvatars(job);
    case 'send_push': return handleSendPush(job);
    case 'delete_post_target': return handleDeletePostTarget(job);
    case 'delete_channel_post': return handleDeleteChannelPost(job);
    case 'sync_channel_posts': return tracked(job, handleSyncChannelPosts);
    case 'youtube_refresh': return tracked(job, handleYoutubeRefresh);
    case 'sync_inbox': return tracked(job, handleSyncInbox);
    case 'sync_comments':
      return tracked(job, async (j) => {
        await handleSyncComments(j);
        // Mentions ride along with the comments sweep (p251), at most hourly.
        const ch = String(j.payload?.channel_id ?? '');
        if (ch) await sweepMentions(ch, j.payload?.on_demand === true).catch((e) => warn(`mentions: ${String(e?.message ?? e)}`));
      });
    case 'sync_mentions': return tracked(job, handleSyncMentions);
    case 'send_message': return handleSendMessage(job);
    case 'reply_comment': return handleReplyComment(job);
    case 'send_private_reply': return handleSendPrivateReply(job);
    case 'start_conversation': return handleStartConversation(job);
    case 'moderate_comment': return handleModerateComment(job);
    case 'auto_reply': return job.payload?.target_kind === 'whatsapp' ? handleWhatsappAuto(job) : handleAutoReply(job);
    case 'push_user': return handlePushUser(job);
    case 'learn_bank': return handleLearnBank(job);
    case 'sync_shop_orders': return handleSyncShopOrders(job);
    case 'sync_crm_shop': return handleSyncCrmShop(job);
    case 'zap_daily': return handleZapDaily(job);
    case 'zap_report': return handleZapReport(job);
    case 'zap_chat_post': return handleZapChatPost(job);
    default: throw new Error(`unknown job kind '${String((job as any)?.kind)}' (job ${job.id})`);
  }
}

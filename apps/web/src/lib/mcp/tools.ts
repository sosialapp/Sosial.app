import { X_INBOX } from '@/lib/xInbox';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import {
  fetchLiveChannels,
  createPost,
  publishPostNow,
  friendlyLimit,
  mediaBlock as checkMediaFit,
  type ComposeArgs,
  type MediaInput,
} from '@/lib/posts';
import { canPostPhotos } from '@/lib/ttPhotoLogin';
import { ingestRemoteMedia, REMOTE_INGEST_BUDGET_MS } from '@/lib/apiPaygMediaIngest';
import { PAYG_VIDEO_MAX_BYTES, paygVideoCapBytes } from '@/lib/apiPaygMediaLimits';
import type { PostWithTargets, ProviderKey } from '@/lib/types';
import { CAPABILITIES } from '@/lib/compat';
import { isPublishableProvider, providerMeta } from '@/lib/providers';
import { isOneTap } from '@/lib/substack';
import { apiClientId, isValidIdempotencyKey } from '@/lib/apiKeys';
import { mcpConfirmGuard } from './confirm';
import { uploadMedia } from './uploadMedia';
import { extraTools } from './moreTools';
import type { PostingMode } from '@/lib/postingMode';
import { mcpRate } from './ratelimit';
import { ok, fail } from './respond';
import { logTool } from './log';
import {
  checkChannelPostDelete,
  checkMessageReply,
  findComment,
  findDmChannel,
  getDmRequest,
  queuePrivateReply,
  queueStartConversation,
  listChannelPosts,
  listConversations,
  listMessages,
  queueChannelPostDelete,
  queueMessageReply,
  type ApiResult,
} from '@/lib/inboxApi';
import { NO_CHANNEL_ACCESS, channelAllowed, channelLimit } from '@/lib/chatAccess';
import { postLocked } from '@/lib/postAccess';
import { COVER_MAX_MS, COVER_MAX_PHOTO, coverOptions, isTikTok, parseTiktokCover, tiktokCoverProblem, type CoverMedia, type TiktokCover } from '@/lib/tiktokCover';
import { addBankNote, BankError, exportBank, listBanksSummary, searchBank } from '@/lib/bankService';
import { BANK_ITEM_LIMITS } from '@/lib/contentBank';
import { getEntitlement } from '@/lib/billing/entitlement';
import {
  deletePostAction,
  getPostDetail,
  resolveTime,
  schedulePostAction,
  unschedulePostAction,
  updatePostAction,
  type ActionResult,
} from '@/lib/postActions';

/**
 * MCP tool implementations, thin adapters over the same service layer the
 * web app uses (`lib/posts.ts` + `lib/compat.ts`). No DB access here beyond
 * what those services already do; no raw SQL; no passthrough. Every tool:
 *  1. is scope-gated by the caller (registerTool wiring in server.ts)
 *  2. enforces confirmation for destructive/imminent actions (mcpConfirmGuard)
 *  3. is rate-limited per token (mcpRate)
 *  4. logs tool/user/outcome/latency, never content or credentials
 */

/* ------------------------------- schemas ------------------------------- */

/** Tools that always need a confirmation (token, or a tap in Sosial in
 *  Approve mode): permanent deletes. */
const CONFIRM_TOOLS = new Set(['delete_post', 'delete_channel_post']);

/** Actions that make something public or change what goes out. Approve mode
 *  asks for a tap in Sosial; Drafts-only mode refuses them. New posts
 *  (create_post) are handled in the tools: Approvals queue or
 *  draft. update_post only counts when the post is not a draft. */
const PUBLIC_TOOLS = new Set([
  'update_post', 'schedule_post', 'unschedule_post',
  'reply_to_comment', 'hide_comment', 'reply_to_message', 'dm_commenter', 'start_conversation',
  'publish_link_page',
]);

/** The field on gated tools (deletes). */
const CONFIRM_DESC =
  'From a prior confirmation_required response for this exact call: the confirmation_token, or the approval_id ' +
  'once the user tapped Approve in Sosial (connections set to Approve first).';

/** A cover in plain words, for the approval a person reads. */
function coverText(c: TiktokCover | null): string {
  if (!c) return 'the first frame';
  if (c.at_ms !== undefined) return `the frame at ${(c.at_ms / 1000).toFixed(1)} s`;
  return c.image_url ?? `photo ${(c.photo_index ?? 0) + 1}`;
}

const SearchBankShape = z.object({
  query: z.string().min(1).max(500).describe('What you are writing about, e.g. "shipping to Singapore" or "summer sale".'),
  bank_id: z.string().uuid().optional().describe('A bank id from list_content_banks. Default: the default bank.'),
  limit: z.number().int().min(1).max(10).optional().describe('Matches to return besides the always-used items (default 5).'),
});

const ReadBankShape = z.object({
  bank_id: z.string().uuid().optional().describe('A bank id from list_content_banks. Default: the default bank.'),
  folder_id: z.string().uuid().optional().describe('Read only this folder (and, by default, its subfolders).'),
  include_subfolders: z.boolean().optional().describe('Default true.'),
  max_chars: z.number().int().min(2000).max(400000).optional().describe('Stop after this many characters (default 100,000).'),
});

const AddBankNoteShape = z.object({
  title: z.string().max(200).describe('Short title, e.g. "Shipping".'),
  text: z.string().min(1).max(20000).describe('The note itself.'),
  bank_id: z.string().uuid().optional().describe('A bank id from list_content_banks. Default: the default bank.'),
  folder_id: z.string().uuid().optional().describe('A folder id from list_content_banks. Default: the bank’s top level.'),
  use_for: z.enum(['facts', 'style', 'both']).optional().describe('"facts" = what to say (default), "style" = how to say it.'),
  always_use: z.boolean().optional().describe('Include it in every post the AI writes. Default false.'),
});

/** A bank service error as the MCP envelope. */
function bankFail(e: unknown) {
  if (e instanceof BankError) {
    const code = e.code === 'not_found' ? 'not_found' : e.code === 'internal_error' ? 'internal_error' : 'validation_failed';
    return fail(code, e.message);
  }
  return fail('internal_error', 'The content bank failed. Try again.');
}

// Note (zod v4 + MCP SDK): z.infer over a *raw shape object* infers unknown,
// so every schema is a z.object(); tools expose `.shape` to registerTool and
// infer arg types from the object itself.

const TiktokCoverShape = z.object({
  at_ms: z.number().int().min(0).max(COVER_MAX_MS).optional().describe('A moment of the video, in milliseconds from the start.'),
  image_url: z.string().url().max(2048).optional().describe('A public link to an own JPEG, PNG or WebP picture. tiktok_business channels only.'),
  photo_index: z.number().int().min(0).max(COVER_MAX_PHOTO).optional().describe('Photo posts: which photo is the cover, counted from 0.'),
}).strict();

const CreatePostShape = z.object({
  content: z.string().min(1).max(40000).describe('Post body text (plain text).'),
  title: z.string().max(200).optional().describe('Optional internal title.'),
  media_ids: z.array(z.string().uuid()).max(10).optional().describe('Photos or videos from the media library (ids from get_media), in order.'),
  media_urls: z.array(z.string().url()).max(5).optional().describe('Public https links to photos or videos to attach (images up to 5 GB, shrunk for each network when posting; videos up to per-platform limits, max 10 GB), e.g. from the content bank.'),
  channel_ids: z.array(z.string().uuid()).min(1).max(100).describe('Connected channel ids to target.'),
  scheduled_at: z.string().optional().describe('ISO 8601 datetime. Omit to keep the post as a draft.'),
  publish_now: z.boolean().optional().describe('true posts right away (instead of a draft or scheduled_at). Follows the connection posting mode.'),
  timezone: z.string().optional().describe('IANA zone for interpreting offset-less times.'),
  tiktok_cover: TiktokCoverShape.optional().describe('The cover on TikTok. Send exactly one of at_ms, image_url or photo_index. Without it TikTok shows the first frame. TikTok does not let a cover be changed after the post is published.'),
  idempotency_key: z.string().min(1).max(128).regex(/\S/, 'no whitespace').optional(),
  confirm: z.string().optional().describe(CONFIRM_DESC),
});

const UploadMediaShape = z.object({
  url: z.string().url().optional().describe('A public https link to an image or video to copy into the library.'),
  filename: z.string().min(1).max(255).optional().describe('File name with extension, e.g. "poster.png". Needed with data_base64 or byte_size.'),
  data_base64: z.string().max(11_200_000).optional().describe('The whole file, base64-encoded (up to 8 MB decoded). For small files only.'),
  byte_size: z.number().int().positive().optional().describe('File size in bytes. With filename and no data_base64, returns an upload_url to PUT the file to.'),
  mime_type: z.string().max(100).optional().describe('e.g. image/png. Default: from the file name.'),
  media_id: z.string().uuid().optional().describe('Finish a direct upload: the media_id upload_media returned, after the file was PUT to upload_url.'),
});

const UpdatePostShape = z.object({
  post_id: z.string().uuid(),
  content: z.string().min(1).max(40000).optional(),
  title: z.string().max(200).optional(),
  scheduled_at: z.string().optional().describe('Move the schedule. Requires posts:schedule.'),
  timezone: z.string().optional(),
  tiktok_cover: TiktokCoverShape.nullable().optional().describe('A new cover for the TikTok channels: exactly one of at_ms, image_url or photo_index, or null to go back to the first frame. Only before the post is published.'),
  idempotency_key: z.string().min(1).max(128).regex(/\S/, 'no whitespace').optional(),
  confirm: z.string().optional().describe(CONFIRM_DESC),
});

const ScheduleShape = z.object({
  post_id: z.string().uuid(),
  scheduled_at: z.string().describe('ISO 8601 datetime, at least 5 minutes in the future.'),
  timezone: z.string().optional(),
  confirm: z.string().optional().describe(CONFIRM_DESC),
});

const ListCommentsShape = z.object({
  channel_id: z.string().uuid().optional().describe('Only comments on this channel.'),
  status: z.enum(['new', 'replied', 'resolved', 'ignored', 'hidden', 'deleted']).optional().describe('Only comments in this state.'),
  unanswered_only: z.boolean().optional().describe('Only comments nobody on this side has answered yet.'),
  limit: z.number().int().min(1).max(50).optional().describe('Default 20.'),
  cursor: z.string().optional().describe('Opaque cursor from a previous page.'),
});

const ListMentionsShape = z.object({
  channel_id: z.string().uuid().optional().describe('Only mentions of this channel.'),
  unanswered_only: z.boolean().optional().describe('Only mentions nobody answered yet.'),
  limit: z.number().int().min(1).max(50).optional().describe('Default 20.'),
  cursor: z.string().optional().describe('Opaque cursor from a previous page.'),
});

const ReplyCommentShape = z.object({
  comment_id: z.string().uuid().describe('The comment to answer (from list_comments).'),
  text: z.string().min(1).max(2000).describe('Reply body, 1-2000 characters. Public on the platform.'),
  confirm: z.string().optional().describe(CONFIRM_DESC),
});

const HideCommentShape = z.object({
  comment_id: z.string().uuid().describe('The comment to hide or unhide (from list_comments).'),
  hide: z.boolean().optional().describe('true (default) hides the comment from the public; false unhides it.'),
  confirm: z.string().optional().describe(CONFIRM_DESC),
});

/** Providers the sync engine can reply on; mirrors the reply-comment function. */
const REPLY_PROVIDERS = new Set([
  'facebook', 'instagram', 'threads', 'mastodon', 'bluesky', 'youtube', 'linkedin',
  'telegram', 'vk', 'wordpress', 'hashnode', 'gmb', 'tiktok_business',
  ...(X_INBOX ? ['x'] : []),
]);
const NO_REPLY_YET: Record<string, string> = {
  devto: 'DEV has no API for writing comments, so answer this one on dev.to.',
  tiktok: 'Unified comments for TikTok are planned.',
  pinterest: 'Comment replies are not exposed by the Pinterest API.',
};
/** Providers that expose hiding/unhiding comments; mirrors moderate-comment. */
const HIDE_COMMENT_PROVIDERS = new Set(['facebook', 'instagram', 'tiktok_business']);

const ListConversationsShape = z.object({
  channel_id: z.string().uuid().optional().describe('Only conversations on this channel.'),
  unread_only: z.boolean().optional().describe('Only conversations with unread messages.'),
  limit: z.number().int().min(1).max(50).optional().describe('Default 20.'),
  cursor: z.string().optional().describe('Opaque cursor from a previous page.'),
});

const ListMessagesShape = z.object({
  conversation_id: z.string().uuid().describe('The conversation to read (from list_conversations).'),
  limit: z.number().int().min(1).max(100).optional().describe('Newest first. Default 30.'),
});

const ReplyMessageShape = z.object({
  conversation_id: z.string().uuid().describe('The conversation to answer (from list_conversations).'),
  text: z.string().min(1).max(2000).describe('Message body, 1-2000 characters. Sent privately to that person.'),
  confirm: z.string().optional().describe(CONFIRM_DESC),
});

const DmCommenterShape = z.object({
  comment_id: z.string().uuid().describe('The comment whose author gets the DM (from list_comments).'),
  text: z.string().min(1).max(2000).describe('Message body, 1-2000 characters. Only that person sees it.'),
  confirm: z.string().optional().describe(CONFIRM_DESC),
});

const StartConversationShape = z.object({
  channel_id: z.string().uuid().describe('The channel to send from (from get_channels).'),
  recipient: z.string().min(1).max(200).describe('Handle, profile link or platform id: alice.bsky.social, @alice@mastodon.social, vk.com/durov, a Telegram numeric id.'),
  text: z.string().min(1).max(2000).describe('Message body, 1-2000 characters.'),
  confirm: z.string().optional().describe(CONFIRM_DESC),
});

const GetMessageRequestShape = z.object({
  request_id: z.string().uuid().describe('From start_conversation.'),
});

const ListChannelPostsShape = z.object({
  channel_id: z.string().uuid().describe('The channel (from get_channels).'),
  limit: z.number().int().min(1).max(50).optional().describe('Newest first. Default 50.'),
});

const DeleteChannelPostShape = z.object({
  channel_post_id: z.string().uuid().describe('The post to delete (an id from list_channel_posts).'),
  confirm: z.string().optional().describe(CONFIRM_DESC),
});

/* ------------------------------ utilities ------------------------------ */

/** inboxApi result → the MCP envelope. */
function fromApi<T>(r: ApiResult<T>) {
  return r.ok ? ok(r.data as Record<string, unknown>) : fail(r.code, r.message);
}

/** A shared post action's result as the MCP envelope. */
function fromAction<T>(r: ActionResult<T>) {
  return r.ok ? ok(r.data as Record<string, unknown>) : fail(r.code, r.message);
}

/** Per-provider character limits as one short warning string, or null. */
function limitWarning(providers: ProviderKey[], content: string): string | null {
  const tooLong = providers
    .map((p) => ({ p, max: CAPABILITIES[p]?.limits?.text }))
    .filter((x) => typeof x.max === 'number' && content.length > (x.max as number));
  if (tooLong.length === 0) return null;
  return `Heads up: content exceeds the limit for ${tooLong.map((x) => providerMeta(x.p).label).join(', ')}. The platform may truncate or reject it.`;
}

function targetChannels<T extends { id: string }>(channels: T[], ids: string[]): T[] {
  const set = new Set(ids);
  return channels.filter((c) => set.has(c.id));
}

/** Human labels for the channels an approval summary names. */
function channelNames(
  channels: { id: string; provider: ProviderKey; handle?: string | null; display_name?: string | null }[],
  ids: string[],
): string {
  const chosen = targetChannels(channels, ids);
  if (!chosen.length) return `${ids.length} channel(s)`;
  return chosen
    .map((c) => {
      const label = providerMeta(c.provider).label;
      const who = c.handle ? `@${String(c.handle).replace(/^@/, '')}` : c.display_name ?? '';
      return who ? `${label} ${who}` : label;
    })
    .join(', ');
}

/** A long body as the user should see it on the approval page. */
function preview(text: string, max = 1800): string {
  return `${text.slice(0, max)}${text.length > max ? '\n… (truncated)' : ''}`;
}

/* -------------------------------- tools -------------------------------- */

export function createMcpTools(opts: {
  sb: SupabaseClient;
  admin: SupabaseClient;
  workspaceId: string;
  userId: string;
  keyId: string;
  role: string;
  /** p257: auto (default), approve (Approvals queue / tap in Sosial) or draft only. */
  postingMode?: PostingMode;
  /** Public origin, for approval links. */
  origin?: string;
  /** PAYG keys keep no post/comment/DM content after the work completes. */
  billingMode?: 'plan' | 'payg';
  /** Accounts a pay as you go key may read, already worked out. null = all. */
  channels?: string[] | null;
}) {
  const { sb, admin, workspaceId, userId, keyId } = opts;
  const apiPayg = opts.billingMode === 'payg';
  const postingMode: PostingMode = opts.postingMode ?? 'auto';
  // Approve mode: new posts are created as a member's would be, so they wait
  // in the Approvals queue until an owner or admin approves them in Sosial.
  const role = postingMode === 'approve' ? 'member' : opts.role;
  const writeGuard = mcpConfirmGuard(admin, workspaceId, keyId, {
    approval: postingMode === 'approve',
    origin: opts.origin,
  });
  // Extra per-operation guard shared by every key in the workspace. The
  // global request budget is enforced in Postgres by verifyApiKey.
  const rate = mcpRate(admin, workspaceId);

  /** What create_post reports, per posting mode. */
  const postOutcome = (scheduleIso: string | null): Record<string, unknown> => {
    if (!scheduleIso) return { status: 'draft' };
    if (postingMode === 'draft') {
      return { status: 'draft', note: 'Saved as a draft: this connection is set to Drafts only. The user publishes it in Sosial.' };
    }
    if (postingMode === 'approve') {
      return { status: 'waiting_for_approval', note: 'In the Approvals queue in Sosial. It goes out at scheduled_at once the user approves it. Nothing more to do.' };
    }
    // A teammate's own post, whatever the connection's mode (p343).
    if (role === 'member') {
      return { status: 'waiting_for_approval', note: 'In the Approvals queue in Sosial. It goes out once an owner or admin of the team approves it. Nothing more to do.' };
    }
    return { status: 'scheduled' };
  };

  const guard = async (
    tool: string,
    args: Record<string, unknown>,
    opts2: { destructive?: boolean; write?: boolean; needsConfirmation?: boolean; summary: () => Promise<string> | string },
  ): Promise<{ blocked?: ReturnType<typeof fail> } & Record<string, unknown>> => {
    const r = rate.take(tool, opts2.write ? 'write' : 'read');
    if (!r.allowed) {
      await logTool(admin, keyId, workspaceId, userId, tool, 'rate_limited', 0);
      return { blocked: fail('rate_limited', `Rate limit reached. Retry after ${r.retryAfterSeconds}s.`) };
    }
    // p257 posting mode. Auto: the user approved the connection once, so
    // everything runs in one call except permanent deletes (token round-trip).
    let isPublic = PUBLIC_TOOLS.has(tool);
    // Turning auto-replies live makes Sosial reply in public on its own.
    if (tool === 'save_auto_reply') isPublic = args.live === true;
    if (tool === 'set_auto_replies') isPublic = args.dry_run === false || args.paused === false;
    if (tool === 'update_link_page') isPublic = args.published === true;
    if (isPublic && tool === 'update_post' && !args.scheduled_at) {
      const { data: p } = await admin.from('posts').select('status').eq('id', String(args.post_id ?? '')).eq('workspace_id', workspaceId).maybeSingle();
      isPublic = (p as { status?: string } | null)?.status !== 'draft';
    }
    if (postingMode === 'draft' && isPublic) {
      await logTool(admin, keyId, workspaceId, userId, tool, 'denied', 0);
      return {
        blocked: fail('forbidden', 'This connection is set to Drafts only in Sosial, so it cannot publish, schedule, reply or send messages. ' +
          'Create or edit drafts instead and tell the user they are ready to review. The user can change this in Sosial under Team, API keys.'),
      };
    }
    const needsApproval = CONFIRM_TOOLS.has(tool) || (postingMode === 'approve' && isPublic);
    if (!needsApproval) return {};
    const c = await writeGuard.check(tool, args, opts2.summary, opts2.destructive === true, (args as { confirm?: string }).confirm);
    if (c.denied) {
      await logTool(admin, keyId, workspaceId, userId, tool, 'denied', 0);
      return { blocked: fail('forbidden', c.message ?? 'The user denied this action.') };
    }
    if (c.required) {
      await logTool(admin, keyId, workspaceId, userId, tool, 'confirmation_required', 0);
      const target = c.approvalId
        ? { approval_id: c.approvalId, approval_url: c.approvalUrl }
        : { confirmation_token: c.token };
      return {
        blocked: fail('confirmation_required', c.message ?? 'Confirmation required.', {
          ...target,
          summary: c.summary,
          expires_in: c.expiresIn,
        }),
      };
    }
    return {};
  };

  const guardTyped = <A extends object>(
    tool: string,
    args: A,
    opts2: { destructive?: boolean; write?: boolean; needsConfirmation?: boolean; summary: () => Promise<string> | string },
  ): Promise<{ blocked?: ReturnType<typeof fail> } & Record<string, unknown>> =>
    guard(tool, args as Record<string, unknown>, opts2);

  return {
    // p258: analytics and auto-replies (moreTools.ts). They use the person's
    // real role, not the Approve-first member role.
    ...extraTools({ admin, workspaceId, role: opts.role, userId, guard: guardTyped, channels: opts.channels }),
    create_post: {
      scope: 'posts:write' as const,
      destructive: false,
      shape: CreatePostShape,
      summaryText: 'Create a post (draft, or scheduled when scheduled_at is provided). This targets the channels you list. tiktok_cover picks the cover on TikTok.',
      run: async (args: z.infer<typeof CreatePostShape>) => {
        // Only on the channels this person has in Team (p342).
        const limit = await channelLimit(admin, workspaceId, userId);
        if (args.channel_ids.some((id) => !channelAllowed(limit, id))) return fail('forbidden', NO_CHANNEL_ACCESS);
        const g = await guardTyped('create_post', args, {
          write: true,
          // A draft touches nothing public; scheduling or publishing does.
          needsConfirmation: Boolean(args.scheduled_at || args.publish_now),
          summary: async () => {
            const when = args.scheduled_at ? resolveTime(args.scheduled_at, args.timezone) : null;
            const channels = (await fetchLiveChannels(admin, workspaceId)).filter((c) => isPublishableProvider(c.provider));
            const where = channelNames(channels, args.channel_ids);
            return `${when ? 'Schedule' : 'Create'} a post on ${where}${when ? ` at ${when.local} (${when.zone})` : ' as a draft'}:\n\n${preview(args.content)}${args.tiktok_cover ? `\n\nTikTok cover: ${coverText(args.tiktok_cover)}` : ''}`;
          },
        });
        if (g.blocked) return g.blocked;

        const channels = (await fetchLiveChannels(admin, workspaceId)).filter((c) => isPublishableProvider(c.provider));
        const chosen = targetChannels(channels, args.channel_ids);
        if (chosen.length === 0) {
          return fail('channel_not_connected', 'None of the listed channel ids are connected in this workspace. Call get_channels first.');
        }
        let cover: TiktokCover | null = null;
        if (args.tiktok_cover) {
          const parsed = parseTiktokCover(args.tiktok_cover);
          if ('error' in parsed) return fail('validation_failed', parsed.error);
          cover = parsed.cover;
        }

        let when: ReturnType<typeof resolveTime> = null;
        let scheduleIso: string | null = null;
        if (args.scheduled_at) {
          when = resolveTime(args.scheduled_at, args.timezone);
          if (!when) return fail('validation_failed', 'scheduled_at is not a valid ISO 8601 datetime.');
          scheduleIso = when.utc;
        }

        // Idempotency: same key returns the original post (client_id unique).
        let clientId: string | undefined;
        if (args.idempotency_key) {
          clientId = apiClientId(keyId, args.idempotency_key);
          const { data: existing } = await admin
            .from('posts')
            .select('id, status, scheduled_at')
            .eq('client_id', clientId)
            .maybeSingle();
          if (existing) return ok({ deduped: true, ...(existing as object) });
        }

        // Media (p259): library items by id, and public links copied to storage
        // with the same limits as the REST API. Videos stream via multipart,
        // so the workspace API and MCP share the 5 GB / per-platform caps.
        const media: MediaInput[] = [];
        const lengths = new Map<string, number | null>();
        const mediaIds = args.media_ids ?? [];
        if (apiPayg && mediaIds.length) {
          return fail('payg_not_available', 'media_ids use the permanent workspace media library. On PAYG keys pass media_urls instead; post media is deleted after publishing.');
        }
        if (mediaIds.length) {
          const { data: rows } = await admin.from('media_assets').select('id, kind, duration_ms').eq('workspace_id', workspaceId).in('id', mediaIds);
          for (const m of (rows ?? []) as { id: string; duration_ms: number | null }[]) lengths.set(m.id, m.duration_ms);
          const kinds = new Map(((rows ?? []) as { id: string; kind: 'image' | 'video' }[]).map((m) => [m.id, m.kind]));
          for (const id of mediaIds) {
            const kind = kinds.get(id);
            if (!kind) return fail('not_found', `media id ${id} is not in this team's media library. Call get_media.`);
            media.push({ mediaId: id, kind });
          }
        }
        const createdMediaIds: string[] = [];
        const cleanupCreatedMedia = async () => {
          for (const mediaId of createdMediaIds) {
            await admin.from('job_queue').upsert(
              {
                kind: 'cleanup_media',
                payload: { media_id: mediaId },
                run_at: new Date().toISOString(),
                idempotency_key: `cleanup_media:${mediaId}`,
              },
              { onConflict: 'idempotency_key', ignoreDuplicates: true },
            );
          }
        };
        let maxVideo = PAYG_VIDEO_MAX_BYTES;
        for (const c of chosen) maxVideo = Math.min(maxVideo, paygVideoCapBytes(c.provider));
        const ingestDeadline = Date.now() + REMOTE_INGEST_BUDGET_MS;
        for (const [i, url] of (args.media_urls ?? []).entries()) {
          const got = await ingestRemoteMedia(admin, {
            url,
            workspaceId,
            userId,
            maxVideoBytes: maxVideo,
            timeoutMs: ingestDeadline - Date.now(),
            label: `media_urls[${i}]`,
          });
          if (!got.ok) {
            await cleanupCreatedMedia();
            return fail('validation_failed', `media_urls[${i}]: ${got.error}`);
          }
          media.push({ mediaId: got.mediaId, kind: got.kind });
          createdMediaIds.push(got.mediaId);
        }
        const blockedMedia = checkMediaFit(chosen.map((c) => c.provider), media.map((m) => ({ kind: m.kind })));
        if (blockedMedia) {
          await cleanupCreatedMedia();
          return fail('validation_failed', blockedMedia.message);
        }
        const files: CoverMedia[] = media.map((m) => ({ kind: m.kind, duration_ms: 'mediaId' in m ? lengths.get(m.mediaId) : null }));
        const coverProblem = cover && tiktokCoverProblem(cover, chosen, files);
        if (coverProblem) {
          await cleanupCreatedMedia();
          return fail('validation_failed', coverProblem);
        }

        const argsCompose: ComposeArgs = {
          workspaceId,
          userId,
          role: role === 'owner' || role === 'admin' ? role : 'member',
          title: args.title ?? '',
          body: args.content,
          mode: postingMode === 'draft' ? 'draft' : args.publish_now ? 'now' : scheduleIso ? 'schedule' : 'draft',
          scheduleIso: args.publish_now ? null : scheduleIso,
          channels: chosen as ComposeArgs['channels'],
          media,
          timezone: args.timezone,
          clientId,
          leadCheck: false, // MCP validates past dates itself (see below)
          apiPayg,
          ...(cover ? { targetOptions: Object.fromEntries(chosen.filter((c) => isTikTok(c.provider)).map((c) => [c.provider, coverOptions(cover)])) } : {}),
        };
        if (scheduleIso && !args.publish_now) {
          const t = new Date(scheduleIso).getTime();
          if (t < Date.now()) return fail('scheduled_in_past', 'scheduled_at is in the past. Pick a future time.');
          if (t < Date.now() + 5 * 60_000) return fail('validation_failed', 'scheduled_at must be at least 5 minutes in the future.');
        }

        try {
          const postId = await createPost(admin, argsCompose);
          return ok({
            post_id: postId,
            ...(args.publish_now && postingMode === 'auto' && role !== 'member'
              ? { status: 'publishing', note: 'Going out now. Call get_post in a minute for each channel’s result and link.' }
              : postOutcome(args.publish_now ? new Date().toISOString() : scheduleIso)),
            scheduled_at: postingMode === 'draft' || args.publish_now ? null : scheduleIso,
            resolved_time: when && !args.publish_now ? { utc: when.utc, local: when.local, timezone: when.zone } : undefined,
            warning: limitWarning(chosen.map((c) => c.provider), args.content) ?? undefined,
          });
        } catch (e) {
          const msg = e instanceof Error ? e.message : 'Could not create the post.';
          if (/scheduled|lead time|past/i.test(msg)) return fail('validation_failed', friendlyLimit(msg));
          return fail('validation_failed', friendlyLimit(msg));
        }
      },
    },

    update_post: {
      scope: 'posts:write' as const,
      destructive: false,
      shape: UpdatePostShape,
      summaryText: 'Edit a post in this workspace. New content goes to every channel that shares the post\'s text; channels with their own text keep it and are listed in kept_own_text. The text of a thread cannot be changed. tiktok_cover changes the cover on TikTok, only before the post is published. Editing content or time of a scheduled post is external-facing.',
      run: async (args: z.infer<typeof UpdatePostShape>) => {
        const locked = await postLocked(admin, workspaceId, userId, args.post_id);
        if (locked) return fromAction(locked);
        const g = await guardTyped('update_post', args, {
          write: true,
          summary: async () => {
            const { data: p } = await admin.from('posts').select('title, body, scheduled_at').eq('id', args.post_id).eq('workspace_id', workspaceId).maybeSingle();
            const pp = p as { title?: string | null; body?: string | null } | null;
            const name = pp?.title ?? pp?.body?.slice(0, 60) ?? args.post_id.slice(0, 8);
            const when = args.scheduled_at ? resolveTime(args.scheduled_at, args.timezone) : null;
            const changes: string[] = [];
            if (args.title) changes.push(`New title: “${args.title}”`);
            if (args.content) changes.push(`New content:\n\n${preview(args.content)}`);
            if (when) changes.push(`New time: ${when.local} (${when.zone})`);
            if (args.tiktok_cover !== undefined) changes.push(`New TikTok cover: ${coverText(args.tiktok_cover)}`);
            return `Edit post “${name}”.\n\n${changes.join('\n\n') || 'No visible change.'}`;
          },
        });
        if (g.blocked) return g.blocked;

        let cover: TiktokCover | null | undefined;
        if (args.tiktok_cover !== undefined) {
          const parsed = parseTiktokCover(args.tiktok_cover);
          if ('error' in parsed) return fail('validation_failed', parsed.error);
          cover = parsed.cover;
        }
        return fromAction(await updatePostAction(admin, workspaceId, args.post_id, {
          content: args.content, title: args.title, scheduled_at: args.scheduled_at, timezone: args.timezone, tiktok_cover: cover,
        }, userId));
      },
    },

    schedule_post: {
      scope: 'posts:schedule' as const,
      destructive: false,
      shape: ScheduleShape,
      summaryText: 'Schedule an existing draft for publishing at the given time. It will go out to its channels at that time.',
      run: async (args: z.infer<typeof ScheduleShape>) => {
        const locked = await postLocked(admin, workspaceId, userId, args.post_id);
        if (locked) return fromAction(locked);
        const g = await guardTyped('schedule_post', args, {
          write: true,
          summary: async () => {
            const when = resolveTime(args.scheduled_at, args.timezone);
            const { data: p } = await admin.from('posts').select('title, body').eq('id', args.post_id).eq('workspace_id', workspaceId).maybeSingle();
            const pp = p as { title?: string | null; body?: string | null } | null;
            const name = pp?.title ?? pp?.body?.slice(0, 60) ?? args.post_id.slice(0, 8);
            return `Schedule post “${name}” for ${when?.local ?? args.scheduled_at} (${when?.zone ?? '?'}).`;
          },
        });
        if (g.blocked) return g.blocked;

        return fromAction(await schedulePostAction(admin, workspaceId, args.post_id, args.scheduled_at, args.timezone, userId));
      },
    },

    unschedule_post: {
      scope: 'posts:schedule' as const,
      destructive: false,
      shape: { post_id: z.string().uuid(), confirm: z.string().optional().describe(CONFIRM_DESC) },
      summaryText: 'Cancel a scheduled post: it goes back to draft and is not published. Channels that already posted stay live, the rest are skipped. To remove the post instead, use delete_post.',
      run: async (args: { post_id: string; confirm?: string }) => {
        const locked = await postLocked(admin, workspaceId, userId, args.post_id);
        if (locked) return fromAction(locked);
        const g = await guardTyped('unschedule_post', args, {
          destructive: true,
          summary: async () => {
            const { data: p } = await admin.from('posts').select('title, body').eq('id', args.post_id).eq('workspace_id', workspaceId).maybeSingle();
            return `Return post “${(p as { title?: string } | null)?.title ?? (p as { body?: string } | null)?.body?.slice(0, 60) ?? args.post_id.slice(0, 8)}- to draft`;
          },
        });
        if (g.blocked) return g.blocked;

        return fromAction(await unschedulePostAction(admin, workspaceId, args.post_id));
      },
    },

    delete_post: {
      scope: 'posts:delete' as const,
      destructive: true,
      shape: { post_id: z.string().uuid(), confirm: z.string().optional().describe(CONFIRM_DESC) },
      summaryText: 'Delete a post in this workspace. This permanently removes the post and its per-channel targets.',
      run: async (args: { post_id: string; confirm?: string }) => {
        const locked = await postLocked(admin, workspaceId, userId, args.post_id);
        if (locked) return fromAction(locked);
        const g = await guardTyped('delete_post', args, {
          destructive: true,
          summary: async () => {
            const { data: p } = await admin.from('posts').select('title, body, status').eq('id', args.post_id).eq('workspace_id', workspaceId).maybeSingle();
            const pp = p as { title?: string; body?: string; status?: string } | null;
            return `Delete ${pp?.status ?? ''} post “${pp?.title ?? pp?.body?.slice(0, 60) ?? args.post_id.slice(0, 8)}-`;
          },
        });
        if (g.blocked) return g.blocked;
        return fromAction(await deletePostAction(admin, workspaceId, args.post_id));
      },
    },

    get_post: {
      scope: 'posts:read' as const,
      destructive: false,
      shape: { post_id: z.string().uuid() },
      summaryText: 'Read one post: status, channels, media summary. TikTok channels carry tiktok_cover: the picked cover, or null for the first frame.',
      run: async (args: { post_id: string }) => {
        const g = await guardTyped('get_post', args, { summary: () => 'Read a post' });
        if (g.blocked) return g.blocked;
        return fromAction(await getPostDetail(admin, workspaceId, args.post_id));
      },
    },

    get_scheduled_posts: {
      scope: 'posts:read' as const,
      destructive: false,
      shape: {
        start_date: z.string().optional().describe('ISO date (inclusive).'),
        end_date: z.string().optional().describe('ISO date (inclusive).'),
        channel_id: z.string().uuid().optional(),
        limit: z.number().int().min(1).max(50).optional().describe('Default 20.'),
        cursor: z.string().optional().describe('Opaque cursor from a previous page.'),
      },
      summaryText: 'List upcoming scheduled posts (next 7 days by default, capped).',
      run: async (args: { start_date?: string; end_date?: string; channel_id?: string; limit?: number; cursor?: string }) => {
        const g = await guardTyped('get_scheduled_posts', args, { summary: () => 'List scheduled posts' });
        if (g.blocked) return g.blocked;
        const limit = args.limit ?? 20;
        const startIso = args.start_date ? new Date(`${args.start_date}T00:00:00Z`).toISOString() : new Date().toISOString();
        const endIso = args.end_date
          ? new Date(`${args.end_date}T23:59:59Z`).toISOString()
          : new Date(Date.now() + 7 * 86_400_000).toISOString();
        let q = admin
          .from('posts')
          .select('id, title, body, status, scheduled_at, timezone, post_targets(provider, channel_id, status, scheduled_at)')
          .eq('workspace_id', workspaceId)
          .in('status', ['queued'])
          .gte('scheduled_at', startIso)
          .lte('scheduled_at', endIso)
          .order('scheduled_at', { ascending: true })
          .range(0, limit); // cursor page: range window; cursor adds an offset
        if (args.cursor) {
          const off = Number.parseInt(args.cursor, 10);
          if (Number.isFinite(off)) q = q.range(off, off + limit - 1);
        }
        const { data } = await q;
        const rows = (data ?? []) as PostWithTargets[];
        const filtered = args.channel_id
          ? rows.filter((r) => r.post_targets?.some((t) => t.channel_id === args.channel_id))
          : rows;
        const next = rows.length === limit ? String((args.cursor ? Number.parseInt(args.cursor, 10) : 0) + limit) : null;
        return ok({ posts: filtered, next_cursor: next });
      },
    },

    get_channels: {
      scope: 'channels:read' as const,
      destructive: false,
      shape: {},
      summaryText:
        'List connected channels (id, platform, display name, handle, status, can_post, photos_ready). can_post is false only for inbox-only channels, which still serve comments, DMs, latest posts and analytics. TikTok channels (tiktok_business is the one TikTok connection) carry photos_ready: false until the account approves the second TikTok login that photo posts need; videos post either way. one_tap: true (Substack) means Sosial cannot publish there by itself: at post time the person gets a reminder and finishes the post with one tap, and its target shows the status ready until then. Never tokens.',
      run: async () => {
        const g = await guardTyped('get_channels', {}, { summary: () => 'List channels' });
        if (g.blocked) return g.blocked;
        const channels = await fetchLiveChannels(admin, workspaceId);
        const limit = await channelLimit(admin, workspaceId, userId);
        return ok({
          channels: channels.map((c) => {
            const canPost = isPublishableProvider(c.provider);
            return {
              id: c.id,
              provider: c.provider,
              display_name: c.display_name,
              handle: c.handle,
              status: c.status,
              can_post: canPost && channelAllowed(limit, c.id),
              inbox_only: !canPost,
              ...(c.provider === 'tiktok_business' ? { photos_ready: canPostPhotos(c, channels) } : {}),
              ...(isOneTap(c.provider) ? { one_tap: true } : {}),
            };
          }),
        });
      },
    },

    get_channel_status: {
      scope: 'channels:read' as const,
      destructive: false,
      shape: { channel_id: z.string().uuid() },
      summaryText: 'Is this channel usable? Returns connected / expired / needs reauth and whether it can publish posts.',
      run: async (args: { channel_id: string }) => {
        const g = await guardTyped('get_channel_status', args, { summary: () => 'Check a channel' });
        if (g.blocked) return g.blocked;
        const channels = await fetchLiveChannels(admin, workspaceId);
        const c = channels.find((x) => x.id === args.channel_id);
        if (!c) return fail('not_found', 'Channel not found in this workspace.');
        const canPost = isPublishableProvider(c.provider);
        return ok({
          channel_id: c.id,
          provider: c.provider,
          status: c.status,
          usable: c.status === 'connected',
          can_post: canPost && channelAllowed(await channelLimit(admin, workspaceId, userId), c.id),
          inbox_only: !canPost,
          ...(c.provider === 'tiktok_business' ? { photos_ready: canPostPhotos(c, channels) } : {}),
        });
      },
    },

    get_media: {
      scope: 'media:read' as const,
      destructive: false,
      shape: {
        search: z.string().max(120).optional(),
        type: z.enum(['image', 'video']).optional(),
        limit: z.number().int().min(1).max(50).optional(),
      },
      summaryText: 'Browse media uploaded to this workspace. Returns ids, type and size, never storage credentials.',
      run: async (args: { search?: string; type?: 'image' | 'video'; limit?: number }) => {
        const g = await guardTyped('get_media', args, { summary: () => 'Browse media' });
        if (g.blocked) return g.blocked;
        let q = admin
          .from('media_assets')
          .select('id, kind, mime_type, byte_size, created_at')
          .eq('workspace_id', workspaceId)
          .eq('status', 'ready')
          .order('created_at', { ascending: false })
          .limit(args.limit ?? 20);
        if (args.type) q = q.eq('kind', args.type);
        const { data, error } = await q;
        if (error) return fail('internal_error', 'Could not list media.');
        return ok({ media: data ?? [] });
      },
    },

    upload_media: {
      scope: 'posts:write' as const,
      destructive: false,
      shape: UploadMediaShape,
      summaryText:
        'Add a photo or video to the media library and get a media_id for create_post. Three ways: ' +
        '(1) url: a public https link, copied in. ' +
        '(2) filename + data_base64: a small file (up to 8 MB) sent inline. ' +
        '(3) filename + byte_size: returns a one-hour upload_url; PUT the raw file to it (e.g. with curl), then call upload_media again with { media_id } to finish. ' +
        'Use (3) for local files when you can run a shell; above about 5 GB it returns one link per part instead. Images up to 5 GB (shrunk for each network when posting), videos up to 10 GB. Nothing is posted.',
      run: async (args: z.infer<typeof UploadMediaShape>) => {
        const g = await guardTyped('upload_media', args, { write: true, summary: () => 'Upload media' });
        if (g.blocked) return g.blocked;
        const r = await uploadMedia(admin, { workspaceId, userId }, args);
        return r.ok ? ok(r.data) : fail(r.code, r.message);
      },
    },

    list_comments: {
      scope: 'comments:read' as const,
      destructive: false,
      shape: ListCommentsShape,
      summaryText: 'Read comments people left on this workspace\u2019s posts, newest first. Never tokens.',
      run: async (args: z.infer<typeof ListCommentsShape>) => {
        const g = await guardTyped('list_comments', args, { summary: () => 'Read comments' });
        if (g.blocked) return g.blocked;
        const limit = args.limit ?? 20;
        let q = admin
          .from('comments')
          .select('id, channel_id, platform, kind, external_post_id, parent_external_id, author_name, body, created_at, status, is_own')
          .eq('workspace_id', workspaceId)
          .neq('platform', X_INBOX ? '' : 'x') // X rows only with the X inbox switch on
          .order('created_at', { ascending: false })
          .limit(limit); // cursor page: range window; cursor adds an offset
        const only = await channelLimit(admin, workspaceId, userId);
        if (only) q = q.in('channel_id', only);
        if (args.channel_id) q = q.eq('channel_id', args.channel_id);
        if (args.status) q = q.eq('status', args.status);
        if (args.unanswered_only) q = q.eq('status', 'new').eq('is_own', false);
        if (args.cursor) {
          const off = Number.parseInt(args.cursor, 10);
          if (Number.isFinite(off)) q = q.range(off, off + limit - 1);
        }
        const { data, error } = await q;
        if (error) return fail('internal_error', 'Could not load comments.');
        const rows = (data ?? []) as { id: string }[];
        const next = rows.length === limit ? String((args.cursor ? Number.parseInt(args.cursor, 10) : 0) + limit) : null;
        return ok({ comments: data ?? [], next_cursor: next });
      },
    },

    list_mentions: {
      scope: 'comments:read' as const,
      destructive: false,
      shape: ListMentionsShape,
      summaryText:
        'Read posts elsewhere that mention or tag this workspace\u2019s channels (Bluesky, Mastodon, Facebook, Instagram), newest first. Answer one with reply_to_comment using its id (not on Instagram), or DM the author with dm_commenter.',
      run: async (args: z.infer<typeof ListMentionsShape>) => {
        const g = await guardTyped('list_mentions', args, { summary: () => 'Read mentions' });
        if (g.blocked) return g.blocked;
        const limit = args.limit ?? 20;
        const off = args.cursor ? Number.parseInt(args.cursor, 10) : 0;
        const start = Number.isFinite(off) ? off : 0;
        let q = admin
          .from('comments')
          .select('id, channel_id, platform, external_post_id, author_name, body, created_at, status')
          .eq('workspace_id', workspaceId)
          .eq('kind', 'mention')
          .order('created_at', { ascending: false })
          .range(start, start + limit - 1);
        const only = await channelLimit(admin, workspaceId, userId);
        if (only) q = q.in('channel_id', only);
        if (args.channel_id) q = q.eq('channel_id', args.channel_id);
        if (args.unanswered_only) q = q.eq('status', 'new');
        const { data, error } = await q;
        if (error) return fail('internal_error', 'Could not load mentions.');
        const rows = data ?? [];
        return ok({ mentions: rows, next_cursor: rows.length === limit ? String(start + limit) : null });
      },
    },

    reply_to_comment: {
      scope: 'comments:write' as const,
      destructive: true,
      shape: ReplyCommentShape,
      summaryText: 'Post a public reply to a comment, as the connected channel. This is externally visible.',
      run: async (args: z.infer<typeof ReplyCommentShape>) => {
        // Before the confirmation, which quotes the comment.
        const seen = await findComment(admin, workspaceId, args.comment_id, await channelLimit(admin, workspaceId, userId));
        if (!seen.ok) return fromApi(seen);
        const g = await guardTyped('reply_to_comment', args, {
          destructive: true,
          write: true,
          summary: async () => {
            const { data: c } = await admin
              .from('comments')
              .select('author_name, body')
              .eq('id', args.comment_id)
              .eq('workspace_id', workspaceId)
              .maybeSingle();
            const cm = c as { author_name?: string | null; body?: string | null } | null;
            const quote = cm?.body ? ` on “${cm.body.slice(0, 140)}${cm.body.length > 140 ? '…' : ''}”` : '';
            return `Reply publicly to ${cm?.author_name ?? 'a comment'}${quote}:\n\n${preview(args.text, 1500)}`;
          },
        });
        if (g.blocked) return g.blocked;

        const { data: c } = await admin
          .from('comments')
          .select('id, workspace_id, channel_id, is_own, status')
          .eq('id', args.comment_id)
          .eq('workspace_id', workspaceId)
          .maybeSingle();
        const cm = c as { id: string; channel_id: string; is_own: boolean; status: string } | null;
        if (!cm) return fail('not_found', 'Comment not found in this workspace.');
        if (cm.is_own) return fail('validation_failed', 'That is a reply already sent from this side, not a comment to answer.');
        if (cm.status === 'deleted') return fail('validation_failed', 'That comment was deleted.');

        const { data: ch } = await admin
          .from('connected_channels')
          .select('id, provider, status')
          .eq('id', cm.channel_id)
          .eq('workspace_id', workspaceId)
          .maybeSingle();
        const channel = ch as { id: string; provider: string; status: string } | null;
        if (!channel) return fail('not_found', 'The channel that owns this comment is gone.');
        if (channel.status !== 'connected') return fail('channel_not_connected', 'That channel is disconnected. Reconnect it in Connect.');
        if (NO_REPLY_YET[channel.provider]) return fail('validation_failed', NO_REPLY_YET[channel.provider]);
        if (!REPLY_PROVIDERS.has(channel.provider)) return fail('validation_failed', 'Replies are not supported for this channel yet.');

        const { error } = await admin.rpc('enqueue_reply_comment', {
          p_channel: channel.id,
          p_comment: cm.id,
          p_text: args.text,
          p_api_payg: apiPayg,
        });
        if (error) {
          const limited = error.message.match(/rate_limited:\s*([^\n]+)/i);
          if (limited) return fail('rate_limited', limited[1].trim());
          if (/invalid_message/i.test(error.message)) return fail('validation_failed', 'Write a reply between 1 and 2000 characters.');
          return fail('internal_error', 'Could not queue the reply.');
        }
        return ok({ comment_id: cm.id, channel_id: channel.id, provider: channel.provider, queued: true });
      },
    },

    hide_comment: {
      scope: 'comments:write' as const,
      destructive: false,
      shape: HideCommentShape,
      summaryText:
        'Hide or unhide a public comment (from list_comments). Supported on Facebook, Instagram and TikTok. Reversible and never deletes the comment.',
      run: async (args: z.infer<typeof HideCommentShape>) => {
        const hide = args.hide !== false;
        const seen = await findComment(admin, workspaceId, args.comment_id, await channelLimit(admin, workspaceId, userId));
        if (!seen.ok) return fromApi(seen);
        const g = await guardTyped('hide_comment', args, {
          write: true,
          summary: async () => {
            const { data: c } = await admin
              .from('comments')
              .select('author_name, body')
              .eq('id', args.comment_id)
              .eq('workspace_id', workspaceId)
              .maybeSingle();
            const cm = c as { author_name?: string | null; body?: string | null } | null;
            const quote = cm?.body ? ` on "${cm.body.slice(0, 140)}${cm.body.length > 140 ? '...' : ''}"` : '';
            return `${hide ? 'Hide' : 'Unhide'} comment by ${cm?.author_name ?? 'a commenter'}${quote}.`;
          },
        });
        if (g.blocked) return g.blocked;

        const { data: c } = await admin
          .from('comments')
          .select('id, channel_id, is_own, status')
          .eq('id', args.comment_id)
          .eq('workspace_id', workspaceId)
          .maybeSingle();
        const cm = c as { id: string; channel_id: string; is_own: boolean; status: string } | null;
        if (!cm) return fail('not_found', 'Comment not found in this workspace.');
        if (cm.is_own) return fail('validation_failed', 'Your own replies cannot be hidden.');
        if (cm.status === 'deleted') return fail('validation_failed', 'That comment was deleted.');

        const { data: ch } = await admin
          .from('connected_channels')
          .select('id, provider, status')
          .eq('id', cm.channel_id)
          .eq('workspace_id', workspaceId)
          .maybeSingle();
        const channel = ch as { id: string; provider: string; status: string } | null;
        if (!channel) return fail('not_found', 'The channel that owns this comment is gone.');
        if (channel.status !== 'connected') return fail('channel_not_connected', 'That channel is disconnected. Reconnect it in Connect.');
        if (!HIDE_COMMENT_PROVIDERS.has(channel.provider)) {
          return fail('validation_failed', 'Hiding comments is supported on Facebook, Instagram and TikTok only.');
        }

        const { error } = await admin.rpc('enqueue_moderate_comment', {
          p_channel: channel.id,
          p_comment: cm.id,
          p_hide: hide,
        });
        if (error) {
          const limited = error.message.match(/rate_limited:\s*([^\n]+)/i);
          if (limited) return fail('rate_limited', limited[1].trim());
          return fail('internal_error', 'Could not queue the comment moderation.');
        }
        return ok({ comment_id: cm.id, channel_id: channel.id, provider: channel.provider, hidden: hide, queued: true });
      },
    },

    list_conversations: {
      scope: 'messages:read' as const,
      destructive: false,
      shape: ListConversationsShape,
      summaryText: 'List direct-message conversations on this workspace\u2019s channels, newest first, with the last message. Never tokens.',
      run: async (args: z.infer<typeof ListConversationsShape>) => {
        const g = await guardTyped('list_conversations', args, { summary: () => 'Read DM conversations' });
        if (g.blocked) return g.blocked;
        const off = args.cursor ? Number.parseInt(args.cursor, 10) : 0;
        return fromApi(await listConversations(admin, workspaceId, {
          channels: await channelLimit(admin, workspaceId, userId),
          channelId: args.channel_id,
          unreadOnly: args.unread_only,
          limit: args.limit,
          offset: Number.isFinite(off) ? off : 0,
        }));
      },
    },

    list_messages: {
      scope: 'messages:read' as const,
      destructive: false,
      shape: ListMessagesShape,
      summaryText: 'Read the messages in one DM conversation, newest first. direction is "in" (from the person) or "out" (from the channel).',
      run: async (args: z.infer<typeof ListMessagesShape>) => {
        const g = await guardTyped('list_messages', args, { summary: () => 'Read a DM conversation' });
        if (g.blocked) return g.blocked;
        return fromApi(await listMessages(admin, workspaceId, args.conversation_id, args.limit ?? 30, await channelLimit(admin, workspaceId, userId)));
      },
    },

    reply_to_message: {
      scope: 'messages:write' as const,
      destructive: true,
      shape: ReplyMessageShape,
      summaryText: 'Send a direct message in an existing conversation, as the connected channel. The person receives it.',
      run: async (args: z.infer<typeof ReplyMessageShape>) => {
        const target = await checkMessageReply(admin, workspaceId, args.conversation_id, await channelLimit(admin, workspaceId, userId));
        if (!target.ok) return fromApi(target);
        const g = await guardTyped('reply_to_message', args, {
          destructive: true,
          write: true,
          summary: () => `Send a DM to ${target.data.participant_name ?? 'this person'} on ${target.data.platform}:\n\n${preview(args.text, 1500)}`,
        });
        if (g.blocked) return g.blocked;
        return fromApi(await queueMessageReply(admin, target.data, args.text, apiPayg));
      },
    },

    dm_commenter: {
      scope: 'messages:write' as const,
      destructive: true,
      shape: DmCommenterShape,
      summaryText:
        'Send a private direct message to the person who wrote a comment (from list_comments). Facebook and Instagram allow one per comment, within 7 days; Telegram only if they started your bot; VK only if they allow community messages.',
      run: async (args: z.infer<typeof DmCommenterShape>) => {
        const cm = await findComment(admin, workspaceId, args.comment_id, await channelLimit(admin, workspaceId, userId));
        if (!cm.ok) return fromApi(cm);
        const g = await guardTyped('dm_commenter', args, {
          destructive: true,
          write: true,
          summary: () => `Send a private message to ${cm.data.author_name ?? 'the commenter'} on ${cm.data.platform}, about their comment \u201c${preview(cm.data.body, 120)}\u201d:\n\n${preview(args.text, 1500)}`,
        });
        if (g.blocked) return g.blocked;
        return fromApi(await queuePrivateReply(admin, cm.data, args.text, apiPayg));
      },
    },

    start_conversation: {
      scope: 'messages:write' as const,
      destructive: true,
      shape: StartConversationShape,
      summaryText:
        'Start a new direct message to someone by handle, as one of the workspace\u2019s channels. Works on Bluesky, Mastodon, Telegram (people who started your bot, by numeric id) and VK; Facebook and Instagram never allow it. Returns a request_id for get_message_request.',
      run: async (args: z.infer<typeof StartConversationShape>) => {
        const ch = await findDmChannel(admin, workspaceId, args.channel_id, await channelLimit(admin, workspaceId, userId));
        if (!ch.ok) return fromApi(ch);
        const g = await guardTyped('start_conversation', args, {
          destructive: true,
          write: true,
          summary: () => `Send a new direct message to ${args.recipient} on ${ch.data.provider}:\n\n${preview(args.text, 1500)}`,
        });
        if (g.blocked) return g.blocked;
        return fromApi(await queueStartConversation(admin, ch.data, args.recipient, args.text, apiPayg));
      },
    },

    get_message_request: {
      scope: 'messages:read' as const,
      destructive: false,
      shape: GetMessageRequestShape,
      summaryText: 'Check a message started with start_conversation: queued, sent (with its conversation_id) or failed (with the reason).',
      run: async (args: z.infer<typeof GetMessageRequestShape>) => {
        const g = await guardTyped('get_message_request', args, { summary: () => 'Check a started message' });
        if (g.blocked) return g.blocked;
        return fromApi(await getDmRequest(admin, workspaceId, args.request_id, await channelLimit(admin, workspaceId, userId)));
      },
    },

    list_channel_posts: {
      scope: 'posts:read' as const,
      destructive: false,
      shape: ListChannelPostsShape,
      summaryText:
        'List the latest posts (up to 50) on one connected channel, made in Sosial or directly on the network, with likes, comments, shares and views. Ids work with delete_channel_post when can_delete is true; delete_note says why not.',
      run: async (args: z.infer<typeof ListChannelPostsShape>) => {
        const g = await guardTyped('list_channel_posts', args, { summary: () => 'List latest channel posts' });
        if (g.blocked) return g.blocked;
        return fromApi(await listChannelPosts(admin, workspaceId, args.channel_id, args.limit ?? 50, await channelLimit(admin, workspaceId, userId)));
      },
    },

    delete_channel_post: {
      scope: 'posts:delete' as const,
      destructive: true,
      shape: DeleteChannelPostShape,
      summaryText:
        'Delete one of a channel\u2019s latest posts ON THE NETWORK (from list_channel_posts), made in Sosial or not. It disappears for everyone and cannot be undone (WordPress: moved to trash; Dev.to: unpublished). Not where list_channel_posts says can_delete: false (TikTok, Instagram accounts connected with an Instagram login): tell the user to delete it in the app.',
      run: async (args: z.infer<typeof DeleteChannelPostShape>) => {
        const post = await checkChannelPostDelete(admin, workspaceId, args.channel_post_id, role);
        if (!post.ok) return fromApi(post);
        if (post.data.deleted_at) return fromApi(await queueChannelPostDelete(admin, post.data));
        const g = await guardTyped('delete_channel_post', args, {
          destructive: true,
          summary: () => `Delete this ${post.data.provider} post on the network (cannot be undone):\n\n${preview(post.data.body ?? post.data.url ?? post.data.id, 300)}`,
        });
        if (g.blocked) return g.blocked;
        return fromApi(await queueChannelPostDelete(admin, post.data));
      },
    },

    /* ------------------------------------------------ content bank (p183) */

    list_content_banks: {
      scope: 'bank:read' as const,
      destructive: false,
      shape: z.object({}),
      summaryText:
        'List this team’s content banks (brand or client reference libraries) with their folders and item counts. ' +
        'Start here, then read_content_bank or search_content_bank before writing posts so they use the brand’s own facts and voice.',
      run: async (args: Record<string, never>) => {
        const g = await guardTyped('list_content_banks', args, { summary: () => 'List content banks' });
        if (g.blocked) return g.blocked;
        try {
          return ok({ banks: await listBanksSummary(admin, workspaceId) });
        } catch (e) {
          return bankFail(e);
        }
      },
    },

    search_content_bank: {
      scope: 'bank:read' as const,
      destructive: false,
      shape: SearchBankShape,
      summaryText:
        'Search one content bank for facts, past posts, templates and media descriptions about a topic. ' +
        'Always returns the brand profile and "always used" items too. Use the results as reference; quote prices and names exactly.',
      run: async (args: z.infer<typeof SearchBankShape>) => {
        const g = await guardTyped('search_content_bank', args, { summary: () => 'Search the content bank' });
        if (g.blocked) return g.blocked;
        try {
          const r = await searchBank(admin, workspaceId, args);
          return ok({ bank: r.bank, results: r.results });
        } catch (e) {
          return bankFail(e);
        }
      },
    },

    read_content_bank: {
      scope: 'bank:read' as const,
      destructive: false,
      shape: ReadBankShape,
      summaryText:
        'Read a whole content bank, or one folder of it, as Markdown: brand profile, notes, saved pages, past posts, templates and media ' +
        'descriptions (with media_id to attach to create_post). Read-only.',
      run: async (args: z.infer<typeof ReadBankShape>) => {
        const g = await guardTyped('read_content_bank', args, { summary: () => 'Read the content bank' });
        if (g.blocked) return g.blocked;
        try {
          const r = await exportBank(admin, workspaceId, args);
          return ok({ bank: r.bank, markdown: r.markdown, items: r.included, left_out: r.omitted });
        } catch (e) {
          return bankFail(e);
        }
      },
    },

    add_to_content_bank: {
      scope: 'bank:write' as const,
      destructive: false,
      shape: AddBankNoteShape,
      summaryText:
        'Save a note to a content bank (a fact, FAQ answer, offer or style rule) so future posts can use it. ' +
        'Adds only; never edits or deletes. Counts toward the plan’s content bank item limit.',
      run: async (args: z.infer<typeof AddBankNoteShape>) => {
        const g = await guardTyped('add_to_content_bank', args, { summary: () => 'Add a note to the content bank' });
        if (g.blocked) return g.blocked;
        try {
          const { plan } = await getEntitlement(workspaceId);
          const r = await addBankNote(admin, workspaceId, userId, args, BANK_ITEM_LIMITS[plan]);
          return ok({ bank: r.bank, item: r.item });
        } catch (e) {
          return bankFail(e);
        }
      },
    },
  };
}

export type McpTools = ReturnType<typeof createMcpTools>;


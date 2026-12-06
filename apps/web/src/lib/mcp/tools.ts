import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import {
  fetchLiveChannels,
  createPost,
  publishPostNow,
  reschedulePost,
  assertTikTokTargetsReady,
  deletePost,
  friendlyLimit,
  type ComposeArgs,
} from '@/lib/posts';
import type { PostWithTargets, ProviderKey } from '@/lib/types';
import { CAPABILITIES } from '@/lib/compat';
import { SITE_URL } from '@/lib/instance';
import { providerMeta } from '@/lib/providers';
import { apiClientId, isValidIdempotencyKey } from '@/lib/apiKeys';
import { mcpConfirmGuard } from './confirm';
import { mcpRate } from './ratelimit';
import { ok, fail } from './respond';
import { logTool } from './log';
import { applyGenResult, normalizeResult, type GenPage } from '@/lib/studio/ai';
import {
  applyCardOptions,
  buildDesign,
  DESIGN_TEMPLATE_IDS,
  DESIGN_TEMPLATES,
  type DesignBrand,
  type DesignTemplateId,
} from '@/lib/studio/designApi';
import { ALL_SOCIALS, blankProject, POST_SIZES, type SocialPlatform, type StudioProject } from '@/lib/studio/model';
import { renderProject, withPlanWatermark } from '@/lib/studio/serverRender';
import { addBankNote, BankError, exportBank, listBanksSummary, searchBank } from '@/lib/bankService';
import { BANK_ITEM_LIMITS } from '@/lib/contentBank';
import { getEntitlement } from '@/lib/billing/entitlement';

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

const CreatePostShape = z.object({
  content: z.string().min(1).max(40000).describe('Post body text (plain text).'),
  title: z.string().max(200).optional().describe('Optional internal title.'),
  media_ids: z.array(z.string().uuid()).max(10).optional().describe('media_assets ids to attach.'),
  channel_ids: z.array(z.string().uuid()).min(1).max(100).describe('Connected channel ids to target.'),
  scheduled_at: z.string().optional().describe('ISO 8601 datetime. Omit to keep the post as a draft.'),
  timezone: z.string().optional().describe('IANA zone for interpreting offset-less times.'),
  idempotency_key: z.string().min(1).max(128).regex(/\S/, 'no whitespace').optional(),
  confirm: z.string().optional().describe('confirmation_token from a prior confirmation_required response.'),
});

const PostDesignShape = z.object({
  design_id: z.string().min(1).max(80).describe('A design from create_design (design_id) or list_design_templates (saved_designs[].id).'),
  channel_ids: z.array(z.string().uuid()).min(1).max(100).describe('Connected channel ids to target (get_channels).'),
  content: z.string().max(40000).optional().describe('Post caption. Default: the caption saved with the design.'),
  title: z.string().max(200).optional().describe('Optional internal title.'),
  scheduled_at: z.string().optional().describe('ISO 8601 datetime. Omit to keep the post as a draft.'),
  timezone: z.string().optional().describe('IANA zone for interpreting offset-less times.'),
  idempotency_key: z.string().min(1).max(128).regex(/\S/, 'no whitespace').optional(),
  confirm: z.string().optional().describe('confirmation_token from a prior confirmation_required response.'),
});

const RenderDesignShape = z.object({
  design_id: z.string().min(1).max(80).describe('A design from create_design (design_id) or list_design_templates (saved_designs[].id).'),
});

const UpdatePostShape = z.object({
  post_id: z.string().uuid(),
  content: z.string().min(1).max(40000).optional(),
  title: z.string().max(200).optional(),
  scheduled_at: z.string().optional().describe('Move the schedule. Requires posts:schedule.'),
  timezone: z.string().optional(),
  idempotency_key: z.string().min(1).max(128).regex(/\S/, 'no whitespace').optional(),
  confirm: z.string().optional(),
});

const ScheduleShape = z.object({
  post_id: z.string().uuid(),
  scheduled_at: z.string().describe('ISO 8601 datetime, at least 5 minutes in the future.'),
  timezone: z.string().optional(),
  confirm: z.string().optional(),
});

const ListCommentsShape = z.object({
  channel_id: z.string().uuid().optional().describe('Only comments on this channel.'),
  status: z.enum(['new', 'replied', 'resolved', 'ignored', 'hidden', 'deleted']).optional().describe('Only comments in this state.'),
  unanswered_only: z.boolean().optional().describe('Only comments nobody on this side has answered yet.'),
  limit: z.number().int().min(1).max(50).optional().describe('Default 20.'),
  cursor: z.string().optional().describe('Opaque cursor from a previous page.'),
});

const ReplyCommentShape = z.object({
  comment_id: z.string().uuid().describe('The comment to answer (from list_comments).'),
  text: z.string().min(1).max(2000).describe('Reply body, 1-2000 characters. Public on the platform.'),
  confirm: z.string().optional(),
});

const DesignBlockShape = z.discriminatedUnion('type', [
  z.object({ type: z.literal('free'), heading: z.string().max(120).optional(), lines: z.array(z.string().max(300)).min(1).max(5) }),
  z.object({ type: z.enum(['bullets', 'numbered']), heading: z.string().max(120).optional(), items: z.array(z.string().max(200)).min(1).max(6) }),
  z.object({
    type: z.literal('table'), heading: z.string().max(120).optional(),
    columns: z.array(z.string().max(60)).min(1).max(3), rows: z.array(z.array(z.string().max(60)).max(3)).min(1).max(4),
  }),
  z.object({
    type: z.enum(['bar', 'vbar', 'pie']), heading: z.string().max(120).optional(),
    series: z.array(z.object({ label: z.string().max(40), value: z.number().finite() })).min(2).max(5),
  }),
]);
const CreateDesignShape = z.object({
  name: z.string().max(80).optional().describe('Design name shown in the Studio library.'),
  template: z.enum(DESIGN_TEMPLATE_IDS as [DesignTemplateId, ...DesignTemplateId[]]).optional()
    .describe('Built-in look (see list_design_templates). Default threads-dark.'),
  base_design_id: z.string().max(80).optional()
    .describe('Instead of a built-in template, build on one of the workspace\'s saved Studio designs (its first card\'s look).'),
  size: z.enum(['square', 'portrait', 'story', 'landscape', 'a4']).optional().describe('Default portrait 4:5.'),
  pages: z.array(z.object({
    blocks: z.array(DesignBlockShape).min(1).max(4),
    columns: z.boolean().optional().describe('Put the last two blocks side by side (do / dont, myth / fact, before / after).'),
  })).min(1).max(10)
    .describe('One entry per card. A carousel: hook card, content cards, takeaway card.'),
  caption: z.string().max(5000).optional().describe('Suggested post caption saved with the design.'),
  card_style: z.enum(['minimal', 'threads', 'x', 'facebook', 'instagram', 'bluesky']).optional()
    .describe('Post chrome on every card (Threads, X, Facebook, Instagram, Bluesky or Minimal), on top of the template or saved design. Default: the template style.'),
  logos: z.enum(['brand', 'mono', 'outline', 'tiles']).optional()
    .describe('How the network logos under the card are drawn: brand (the networks own colours; plain white on a dark backdrop), mono (one colour that suits the backdrop), outline (line-drawn) or tiles (four bordered tiles). Default: the template style.'),
  full_card: z.boolean().optional()
    .describe('true: the post card is the whole image, sized to its content, with no backdrop or footer (like a screenshot of a post).'),
  outline: z.object({
    width: z.number().int().min(0).max(4).describe('Border thickness, 0 (none) to 4.'),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe('Hex colour, e.g. #FFFFFF. Default white.'),
  }).optional().describe('Border around a full card (only with full_card: true).'),
  brand: z.object({
    handle: z.string().min(1).max(60).describe('Handle in the card header, without @.'),
    avatar_url: z.string().url().max(500).optional(),
    footer: z.string().max(80).optional().describe('Line under the photo, e.g. "Follow for daily tips".'),
  }).optional().describe('Defaults to the workspace\'s own connected channels.'),
});

/** Providers the sync engine can reply on; mirrors the reply-comment function. */
const REPLY_PROVIDERS = new Set(['facebook', 'instagram', 'threads', 'mastodon', 'bluesky']);
const NO_REPLY_YET: Record<string, string> = {
  youtube: 'Unified comments for YouTube are planned.',
  linkedin: 'Unified comments for LinkedIn are planned.',
  tiktok: 'Unified comments for TikTok are planned.',
  pinterest: 'Comment replies are not exposed by the Pinterest API.',
};

/* ------------------------------ utilities ------------------------------ */

/** Resolve an ISO time to UTC + a display zone; null when unparseable. */
function resolveTime(iso: string, timezone?: string): { utc: string; local: string; zone: string } | null {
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

/* -------------------------------- tools -------------------------------- */

export function createMcpTools(opts: {
  sb: SupabaseClient;
  admin: SupabaseClient;
  workspaceId: string;
  userId: string;
  keyId: string;
  role: string;
}) {
  const { sb, admin, workspaceId, userId, keyId, role } = opts;
  const writeGuard = mcpConfirmGuard(admin, workspaceId, keyId);
  const rate = mcpRate(admin, keyId);

  const guard = async (
    tool: string,
    args: Record<string, unknown>,
    opts2: { destructive?: boolean; write?: boolean; summary: () => Promise<string> | string },
  ): Promise<{ blocked?: ReturnType<typeof fail> } & Record<string, unknown>> => {
    const r = rate.take(tool, opts2.write ? 'write' : 'read');
    if (!r.allowed) {
      await logTool(admin, keyId, workspaceId, userId, tool, 'rate_limited', 0);
      return { blocked: fail('rate_limited', `Rate limit reached. Retry after ${r.retryAfterSeconds}s.`) };
    }
    // Only destructive or externally-visible calls need a confirmation
    // round-trip; plain reads (and other harmless calls) execute straight away.
    if (opts2.destructive !== true && opts2.write !== true) return {};
    const c = await writeGuard.check(tool, args, opts2.summary, opts2.destructive === true, (args as { confirm?: string }).confirm);
    if (c.required) {
      await logTool(admin, keyId, workspaceId, userId, tool, 'confirmation_required', 0);
      return { blocked: fail('confirmation_required', c.message ?? 'Confirmation required.', { confirmation_token: c.token, summary: c.summary, expires_in: c.expiresIn }) };
    }
    return {};
  };

  const guardTyped = <A extends object>(
    tool: string,
    args: A,
    opts2: { destructive?: boolean; write?: boolean; summary: () => Promise<string> | string },
  ): Promise<{ blocked?: ReturnType<typeof fail> } & Record<string, unknown>> =>
    guard(tool, args as Record<string, unknown>, opts2);

  type Rendered = { ok: true; urls: string[]; project: StudioProject } | { ok: false; error: ReturnType<typeof fail> };

  /** Load a saved design and draw every card with the Studio renderer (apps/renderer). */
  const renderSavedDesign = async (designId: string): Promise<Rendered> => {
    const { data: row } = await admin
      .from('library_items')
      .select('data, title')
      .eq('workspace_id', workspaceId)
      .eq('kind', 'project')
      .eq('client_id', designId)
      .is('deleted_at', null)
      .maybeSingle();
    const saved = (row as { data?: StudioProject } | null)?.data;
    if (!saved || !Array.isArray(saved.pages) || !saved.pages.length) {
      return { ok: false, error: fail('not_found', 'No saved design with that id. Use create_design, or list_design_templates for saved ids.') };
    }
    const project = await withPlanWatermark(admin, workspaceId, { ...saved, pages: saved.pages.slice(0, 10) });
    const r = await renderProject(admin, workspaceId, project);
    return r.ok ? { ok: true, urls: r.urls, project } : { ok: false, error: fail(r.code, r.message) };
  };

  return {
    create_post: {
      scope: 'posts:write' as const,
      destructive: false,
      shape: CreatePostShape,
      summaryText: 'Create a post (draft, or scheduled when scheduled_at is provided). This targets the channels you list.',
      run: async (args: z.infer<typeof CreatePostShape>) => {
        const g = await guardTyped('create_post', args, {
          write: true,
          summary: () => {
            const when = args.scheduled_at ? resolveTime(args.scheduled_at, args.timezone) : null;
            return `${when ? 'Schedule' : 'Create'} a post on ${args.channel_ids.length} channel(s): “${args.content.slice(0, 80)}${args.content.length > 80 ? '…' : ''}-${when ? ` at ${when.local} (${when.zone})` : ''}`;
          },
        });
        if (g.blocked) return g.blocked;

        const channels = await fetchLiveChannels(admin, workspaceId);
        const chosen = targetChannels(channels, args.channel_ids);
        if (chosen.length === 0) {
          return fail('channel_not_connected', 'None of the listed channel ids are connected in this workspace. Call get_channels first.');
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

        const mediaIds = args.media_ids ?? [];
        const files: ComposeArgs['files'] = [];
        const mediaBlock = mediaIds.length > 0 ? null : null;
        if (mediaIds.length > 0) {
          return fail('validation_failed', 'media_ids are not supported yet, attach media in the app, or omit media_ids.');
        }
        void mediaBlock;

        const argsCompose: ComposeArgs = {
          workspaceId,
          userId,
          role: role === 'owner' || role === 'admin' ? role : 'member',
          title: args.title ?? '',
          body: args.content,
          mode: scheduleIso ? 'schedule' : 'draft',
          scheduleIso,
          channels: chosen as ComposeArgs['channels'],
          files,
          timezone: args.timezone,
          clientId,
          leadCheck: false, // MCP validates past dates itself (see below)
        };
        if (scheduleIso) {
          const t = new Date(scheduleIso).getTime();
          if (t < Date.now()) return fail('scheduled_in_past', 'scheduled_at is in the past. Pick a future time.');
          if (t < Date.now() + 5 * 60_000) return fail('validation_failed', 'scheduled_at must be at least 5 minutes in the future.');
        }

        try {
          const postId = await createPost(admin, argsCompose);
          return ok({
            post_id: postId,
            status: scheduleIso ? 'scheduled' : 'draft',
            scheduled_at: scheduleIso,
            resolved_time: when ? { utc: when.utc, local: when.local, timezone: when.zone } : undefined,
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
      summaryText: 'Edit a post in this workspace. Editing content or time of a scheduled post is external-facing.',
      run: async (args: z.infer<typeof UpdatePostShape>) => {
        const g = await guardTyped('update_post', args, {
          write: true,
          summary: async () => {
            const { data: p } = await admin.from('posts').select('title, body, scheduled_at').eq('id', args.post_id).eq('workspace_id', workspaceId).maybeSingle();
            return `Edit post “${(p as { title?: string } | null)?.title ?? (p as { body?: string } | null)?.body?.slice(0, 60) ?? args.post_id}-`;
          },
        });
        if (g.blocked) return g.blocked;

        const { data: p } = await admin
          .from('posts')
          .select('id, title, body, status, scheduled_at, timezone')
          .eq('id', args.post_id)
          .eq('workspace_id', workspaceId)
          .maybeSingle();
        const post = p as { id: string; title: string; body: string; status: string; scheduled_at: string | null; timezone: string | null } | null;
        if (!post) return fail('not_found', 'Post not found in this workspace.');

        if (args.scheduled_at !== undefined) {
          if (post.status !== 'draft' && post.status !== 'queued') {
            return fail('validation_failed', `Cannot reschedule a post with status “${post.status}-.`);
          }
          const when = resolveTime(args.scheduled_at, args.timezone ?? post.timezone ?? undefined);
          if (!when) return fail('validation_failed', 'scheduled_at is not a valid ISO 8601 datetime.');
          if (when.utc && new Date(when.utc).getTime() < Date.now() + 5 * 60_000) {
            return fail('scheduled_in_past', 'scheduled_at must be at least 5 minutes in the future.');
          }
          await reschedulePost(admin, args.post_id, when.utc);
        }
        const patch: Record<string, unknown> = {};
        if (args.content !== undefined) patch.body = args.content;
        if (args.title !== undefined) patch.title = args.title;
        if (Object.keys(patch).length > 0) {
          const { error } = await admin.from('posts').update(patch).eq('id', args.post_id).eq('workspace_id', workspaceId);
          if (error) return fail('validation_failed', friendlyLimit(error.message));
        }
        return ok({ post_id: args.post_id, updated: true });
      },
    },

    schedule_post: {
      scope: 'posts:schedule' as const,
      destructive: false,
      shape: ScheduleShape,
      summaryText: 'Schedule an existing draft for publishing at the given time. It will go out to its channels at that time.',
      run: async (args: z.infer<typeof ScheduleShape>) => {
        const g = await guardTyped('schedule_post', args, {
          write: true,
          summary: () => {
            const when = resolveTime(args.scheduled_at, args.timezone);
            return `Schedule post ${args.post_id.slice(0, 8)}… for ${when?.local ?? args.scheduled_at} (${when?.zone ?? '?'})`;
          },
        });
        if (g.blocked) return g.blocked;

        const { data: p } = await admin
          .from('posts')
          .select('id, status, scheduled_at')
          .eq('id', args.post_id)
          .eq('workspace_id', workspaceId)
          .maybeSingle();
        const post = p as { id: string; status: string; scheduled_at: string | null } | null;
        if (!post) return fail('not_found', 'Post not found in this workspace.');
        if (post.status !== 'draft' && post.status !== 'queued') {
          return fail('validation_failed', `Only drafts or queued posts can be scheduled (status: ${post.status}).`);
        }
        const when = resolveTime(args.scheduled_at, args.timezone);
        if (!when) return fail('validation_failed', 'scheduled_at is not a valid ISO 8601 datetime.');
        if (new Date(when.utc).getTime() < Date.now() + 5 * 60_000) {
          return fail('scheduled_in_past', 'scheduled_at must be at least 5 minutes in the future.');
        }
        try {
          // A draft only enters the scheduler once its TikTok audience is set.
          if (post.status === 'draft') await assertTikTokTargetsReady(admin, args.post_id);
          await reschedulePost(admin, args.post_id, when.utc);
        } catch (e) {
          return fail('validation_failed', friendlyLimit(e instanceof Error ? e.message : 'Could not schedule.'));
        }
        // Drafts enter the scheduler the same way the app does it.
        if (post.status === 'draft') {
          await admin.from('posts').update({ status: 'queued' }).eq('id', args.post_id);
          await admin
            .from('post_targets')
            .update({ status: 'queued', scheduled_at: when.utc })
            .eq('post_id', args.post_id)
            .in('status', ['pending']);
        }
        return ok({
          post_id: args.post_id,
          status: 'scheduled',
          scheduled_at: when.utc,
          resolved_time: { utc: when.utc, local: when.local, timezone: when.zone },
        });
      },
    },

    unschedule_post: {
      scope: 'posts:schedule' as const,
      destructive: false,
      shape: { post_id: z.string().uuid(), confirm: z.string().optional() },
      summaryText: 'Return a scheduled post to draft status. It will stop being published.',
      run: async (args: { post_id: string; confirm?: string }) => {
        const g = await guardTyped('unschedule_post', args, {
          destructive: true,
          summary: async () => {
            const { data: p } = await admin.from('posts').select('title, body').eq('id', args.post_id).eq('workspace_id', workspaceId).maybeSingle();
            return `Return post “${(p as { title?: string } | null)?.title ?? (p as { body?: string } | null)?.body?.slice(0, 60) ?? args.post_id.slice(0, 8)}- to draft`;
          },
        });
        if (g.blocked) return g.blocked;

        const { data: p } = await admin
          .from('posts')
          .select('id, status')
          .eq('id', args.post_id)
          .eq('workspace_id', workspaceId)
          .maybeSingle();
        const post = p as { id: string; status: string } | null;
        if (!post) return fail('not_found', 'Post not found in this workspace.');
        if (post.status === 'sent' || post.status === 'partial' || post.status === 'publishing') {
          return fail('validation_failed', 'This post has already been sent (or is mid-flight) and cannot be unscheduled.');
        }
        await admin.from('posts').update({ status: 'draft', scheduled_at: null }).eq('id', args.post_id);
        await admin
          .from('post_targets')
          .update({ status: 'pending', scheduled_at: null })
          .eq('post_id', args.post_id)
          .in('status', ['queued']);
        return ok({ post_id: args.post_id, status: 'draft' });
      },
    },

    delete_post: {
      scope: 'posts:delete' as const,
      destructive: true,
      shape: { post_id: z.string().uuid(), confirm: z.string().optional() },
      summaryText: 'Delete a post in this workspace. This permanently removes the post and its per-channel targets.',
      run: async (args: { post_id: string; confirm?: string }) => {
        const g = await guardTyped('delete_post', args, {
          destructive: true,
          summary: async () => {
            const { data: p } = await admin.from('posts').select('title, body, status').eq('id', args.post_id).eq('workspace_id', workspaceId).maybeSingle();
            const pp = p as { title?: string; body?: string; status?: string } | null;
            return `Delete ${pp?.status ?? ''} post “${pp?.title ?? pp?.body?.slice(0, 60) ?? args.post_id.slice(0, 8)}-`;
          },
        });
        if (g.blocked) return g.blocked;
        const { data: p } = await admin.from('posts').select('id').eq('id', args.post_id).eq('workspace_id', workspaceId).maybeSingle();
        if (!p) return fail('not_found', 'Post not found in this workspace.');
        await deletePost(admin, args.post_id);
        return ok({ post_id: args.post_id, deleted: true });
      },
    },

    get_post: {
      scope: 'posts:read' as const,
      destructive: false,
      shape: { post_id: z.string().uuid() },
      summaryText: 'Read one post: status, channels, media summary.',
      run: async (args: { post_id: string }) => {
        const g = await guardTyped('get_post', args, { summary: () => 'Read a post' });
        if (g.blocked) return g.blocked;
        const { data } = await admin
          .from('posts')
          .select('id, title, body, status, scheduled_at, timezone, sent_at, post_targets(provider, status, remote_url, last_error), post_media(position, media_assets(id, kind, mime_type, byte_size))')
          .eq('id', args.post_id)
          .eq('workspace_id', workspaceId)
          .maybeSingle();
        if (!data) return fail('not_found', 'Post not found in this workspace.');
        return ok(data);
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
      summaryText: 'List connected channels (id, platform, display name, handle, status). Never tokens.',
      run: async () => {
        const g = await guardTyped('get_channels', {}, { summary: () => 'List channels' });
        if (g.blocked) return g.blocked;
        const channels = await fetchLiveChannels(admin, workspaceId);
        return ok({
          channels: channels.map((c) => ({
            id: c.id,
            provider: c.provider,
            display_name: c.display_name,
            handle: c.handle,
            status: c.status,
          })),
        });
      },
    },

    get_channel_status: {
      scope: 'channels:read' as const,
      destructive: false,
      shape: { channel_id: z.string().uuid() },
      summaryText: 'Is this channel usable? Returns connected / expired / needs reauth.',
      run: async (args: { channel_id: string }) => {
        const g = await guardTyped('get_channel_status', args, { summary: () => 'Check a channel' });
        if (g.blocked) return g.blocked;
        const channels = await fetchLiveChannels(admin, workspaceId);
        const c = channels.find((x) => x.id === args.channel_id);
        if (!c) return fail('not_found', 'Channel not found in this workspace.');
        return ok({ channel_id: c.id, provider: c.provider, status: c.status, usable: c.status === 'connected' });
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
          .select('id, channel_id, platform, external_post_id, parent_external_id, author_name, body, created_at, status, is_own')
          .eq('workspace_id', workspaceId)
          .neq('platform', 'x') // X is publishing and analytics only
          .order('created_at', { ascending: false })
          .limit(limit); // cursor page: range window; cursor adds an offset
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

    reply_to_comment: {
      scope: 'comments:write' as const,
      destructive: true,
      shape: ReplyCommentShape,
      summaryText: 'Post a public reply to a comment, as the connected channel. This is externally visible.',
      run: async (args: z.infer<typeof ReplyCommentShape>) => {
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
            const cm = c as { author_name?: string | null } | null;
            return `Reply to ${cm?.author_name ?? 'a comment'}: \u201c${args.text.slice(0, 80)}${args.text.length > 80 ? '\u2026' : ''}\u201d`;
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
        });
        if (error) {
          if (/invalid_message/i.test(error.message)) return fail('validation_failed', 'Write a reply between 1 and 2000 characters.');
          return fail('internal_error', 'Could not queue the reply.');
        }
        return ok({ comment_id: cm.id, channel_id: channel.id, provider: channel.provider, queued: true });
      },
    },

    list_design_templates: {
      scope: 'posts:read' as const,
      destructive: false,
      shape: {},
      summaryText:
        'List card designs to build on: Sosial\'s built-in templates (ids for create_design.template) and this workspace\'s saved Studio designs (ids for create_design.base_design_id).',
      run: async () => {
        const g = await guardTyped('list_design_templates', {}, { summary: () => 'List design templates' });
        if (g.blocked) return g.blocked;
        const { data } = await admin
          .from('library_items')
          .select('client_id, title, updated_at')
          .eq('workspace_id', workspaceId)
          .eq('kind', 'project')
          .is('deleted_at', null)
          .order('updated_at', { ascending: false })
          .limit(30);
        return ok({
          templates: DESIGN_TEMPLATE_IDS.map((id) => ({ id, label: DESIGN_TEMPLATES[id].label, description: DESIGN_TEMPLATES[id].description })),
          saved_designs: ((data ?? []) as { client_id: string; title: string; updated_at: string }[]).map((r) => ({
            id: r.client_id, name: r.title, updated_at: r.updated_at,
          })),
          sizes: POST_SIZES.map((s) => ({ id: s.id, label: s.label, hint: s.hint })),
        });
      },
    },

    create_design: {
      scope: 'posts:write' as const,
      destructive: false,
      shape: CreateDesignShape.shape,
      summaryText:
        'Design a social post card (or a carousel of up to 10 cards) in the Sosial Studio. You write the words and pick block shapes; the template owns colours, fonts, the post-card chrome, avatar and socials footer. ' +
        'Blocks: free {heading?, lines[]} for text, bullets/numbered {heading?, items[]}, table {heading?, columns[], rows[][]}, bar/vbar/pie {heading?, series[{label, value}]}. ' +
        'Look: template (or base_design_id) sets colours; card_style switches the post chrome (threads, x, facebook, instagram, bluesky, minimal) on any template; logos (brand, mono, outline, tiles) changes how the network logos are drawn; full_card: true makes the card the whole image, and outline {width 1-4, color} borders it. ' +
        'Keep it short: 1-3 blocks and under 150 words per card; only chart numbers you can back up. The design is saved to the workspace\'s Studio library (Templates), where the user can edit, export and post it. Nothing is published.',
      run: async (args: z.infer<typeof CreateDesignShape>) => {
        const g = await guardTyped('create_design', args, { summary: () => `Create design "${args.name ?? 'AI design'}"` });
        if (g.blocked) return g.blocked;

        // Brand: what the caller passed, else the workspace's own channels.
        let brand: DesignBrand | undefined = args.brand
          ? { handle: args.brand.handle, avatarUrl: args.brand.avatar_url, footer: args.brand.footer }
          : undefined;
        if (!brand) {
          const live = await fetchLiveChannels(admin, workspaceId);
          const socialSet = new Set<string>(ALL_SOCIALS);
          const first = live.find((c) => c.handle) ?? live[0];
          brand = {
            handle: (first?.handle ?? first?.display_name ?? 'yourbrand').replace(/^@/, ''),
            socials: [...new Map(live.filter((c) => socialSet.has(c.provider)).map((c) => [c.provider, c])).values()]
              .slice(0, 5)
              .map((c) => ({ platform: c.provider as SocialPlatform, handle: c.handle ? `@${c.handle.replace(/^@/, '')}` : '' })),
          };
        }

        let built;
        if (args.base_design_id) {
          // Build on one of the workspace's own saved designs: its first page
          // is the template, the agent's blocks replace the content.
          const { data: row } = await admin
            .from('library_items')
            .select('data')
            .eq('workspace_id', workspaceId)
            .eq('kind', 'project')
            .eq('client_id', args.base_design_id)
            .is('deleted_at', null)
            .maybeSingle();
          const base = (row as { data?: StudioProject } | null)?.data;
          const tpl = base && Array.isArray(base.pages) ? base.pages[0] : null;
          if (!base || !tpl) return fail('not_found', 'No saved design with that id. Call list_design_templates for ids.');
          const gen = normalizeResult(args.pages as GenPage[], {
            prompt: '', language: 'auto', pages: args.pages.length, maxBlocksPerPage: 4, maxWordsPerPage: 180,
          }, 'mcp');
          const ink = tpl.blocks[0]?.textColor;
          const pages = applyGenResult(gen, tpl).map((p) => (ink ? { ...p, blocks: p.blocks.map((b) => ({ ...b, textColor: ink })) } : p));
          if (pages[0] && args.caption) pages[0].caption = args.caption;
          pages.splice(0, pages.length, ...applyCardOptions(pages, { cardStyle: args.card_style, logos: args.logos, fullCard: args.full_card, outline: args.outline }));
          built = {
            project: { ...blankProject(args.name ?? 'AI design'), sizeId: args.size ?? base.sizeId ?? 'portrait', font: base.font ?? 'jakarta', pages },
            warnings: gen.warnings,
          };
        } else {
          built = buildDesign({
            name: args.name, template: args.template, size: args.size, brand, caption: args.caption,
            pages: args.pages as GenPage[], maxBlocksPerPage: 4, maxWordsPerPage: 180,
            cardStyle: args.card_style, logos: args.logos, fullCard: args.full_card, outline: args.outline,
          });
        }
        if (!built.project.pages.length) {
          return fail('validation_failed', 'Nothing drawable came out of those blocks. ' + built.warnings.join(' '));
        }

        const { project } = built;
        const { error } = await admin.from('library_items').upsert(
          {
            workspace_id: workspaceId,
            client_id: project.id,
            kind: 'project',
            title: project.name,
            data: { ...project, _origin: 'web', _updatedAt: Date.now() },
          },
          { onConflict: 'workspace_id,client_id' },
        );
        if (error) return fail('internal_error', 'Could not save the design.');
        return ok({
          design_id: project.id,
          name: project.name,
          cards: project.pages.length,
          size: project.sizeId,
          warnings: built.warnings,
          open_in_sosial: `${SITE_URL}/post-templates`,
          next: 'The design is in the Studio library (Templates). The user can open it there to tweak, export or post it, call render_design with this design_id for PNG images, or post_design to put it on a post.',
        });
      },
    },

    render_design: {
      scope: 'posts:read' as const,
      destructive: false,
      shape: RenderDesignShape.shape,
      summaryText:
        'Render a saved Studio design to PNG images, one per card, exactly as Sosial draws it (same renderer as the Studio and post_design). ' +
        'Use this whenever you need a Sosial-style card as an image: do not try to recreate the style in HTML, CSS or SVG, it will not match. ' +
        'Returns image URLs that stay up for 24 hours. The Sosial watermark follows the workspace plan. Takes about 5-20 s.',
      run: async (args: z.infer<typeof RenderDesignShape>) => {
        const g = await guardTyped('render_design', args, { summary: () => `Render design ${args.design_id}` });
        if (g.blocked) return g.blocked;
        const rendered = await renderSavedDesign(args.design_id);
        if (!rendered.ok) return rendered.error;
        return ok({
          design_id: args.design_id,
          format: 'png',
          images: rendered.urls,
          expires_in_hours: 24,
          watermark: rendered.project.pages[0]?.showWatermark !== false,
        });
      },
    },

    post_design: {
      scope: 'posts:write' as const,
      destructive: false,
      shape: PostDesignShape.shape,
      summaryText:
        'Turn a Studio design into a post: every card is rendered to an image exactly as the Studio draws it (full cards at the card size, rounded corners kept), ' +
        'and the images are attached in card order to a new post on the channels you list. Draft by default; scheduled when scheduled_at is given. ' +
        'Takes about 5-20 s per design. Pass the same idempotency_key to retry safely.',
      run: async (args: z.infer<typeof PostDesignShape>) => {
        const g = await guardTyped('post_design', args, {
          write: true,
          summary: () => {
            const when = args.scheduled_at ? resolveTime(args.scheduled_at, args.timezone) : null;
            return `${when ? 'Schedule' : 'Create'} a post from design ${args.design_id} on ${args.channel_ids.length} channel(s)${when ? ` at ${when.local} (${when.zone})` : ''}`;
          },
        });
        if (g.blocked) return g.blocked;

        const channels = await fetchLiveChannels(admin, workspaceId);
        const chosen = targetChannels(channels, args.channel_ids);
        if (chosen.length === 0) {
          return fail('channel_not_connected', 'None of the listed channel ids are connected in this workspace. Call get_channels first.');
        }

        let when: ReturnType<typeof resolveTime> = null;
        let scheduleIso: string | null = null;
        if (args.scheduled_at) {
          when = resolveTime(args.scheduled_at, args.timezone);
          if (!when) return fail('validation_failed', 'scheduled_at is not a valid ISO 8601 datetime.');
          scheduleIso = when.utc;
          const t = new Date(scheduleIso).getTime();
          if (t < Date.now()) return fail('scheduled_in_past', 'scheduled_at is in the past. Pick a future time.');
          if (t < Date.now() + 5 * 60_000) return fail('validation_failed', 'scheduled_at must be at least 5 minutes in the future.');
        }

        let clientId: string | undefined;
        if (args.idempotency_key) {
          clientId = apiClientId(keyId, args.idempotency_key);
          const { data: existing } = await admin.from('posts').select('id, status, scheduled_at').eq('client_id', clientId).maybeSingle();
          if (existing) return ok({ deduped: true, ...(existing as object) });
        }

        const rendered = await renderSavedDesign(args.design_id);
        if (!rendered.ok) return rendered.error;
        const { urls, project } = rendered;
        const pages = project.pages;
        const caption = (args.content ?? pages[0]?.caption ?? '').trim();

        const files: NonNullable<ComposeArgs['files']> = [];
        const base = (project.name || 'design').replace(/[^\w-]+/g, '-').slice(0, 40) || 'design';
        for (let i = 0; i < urls.length; i++) {
          const res = await fetch(urls[i], { signal: AbortSignal.timeout(30_000) }).catch(() => null);
          if (!res || !res.ok) return fail('internal_error', `Could not read rendered card ${i + 1}.`);
          const buf = await res.arrayBuffer();
          files.push({ file: new File([buf], `${base}-${i + 1}.png`, { type: 'image/png' }), kind: 'image' });
        }

        const argsCompose: ComposeArgs = {
          workspaceId,
          userId,
          role: role === 'owner' || role === 'admin' ? role : 'member',
          title: args.title ?? project.name ?? '',
          body: caption,
          mode: scheduleIso ? 'schedule' : 'draft',
          scheduleIso,
          channels: chosen as ComposeArgs['channels'],
          files,
          timezone: args.timezone,
          clientId,
          leadCheck: false,
        };
        try {
          const postId = await createPost(admin, argsCompose);
          return ok({
            post_id: postId,
            status: scheduleIso ? 'scheduled' : 'draft',
            scheduled_at: scheduleIso,
            images: urls.length,
            resolved_time: when ? { utc: when.utc, local: when.local, timezone: when.zone } : undefined,
            warning: limitWarning(chosen.map((c) => c.provider), caption) ?? undefined,
          });
        } catch (e) {
          const msg = e instanceof Error ? e.message : 'Could not create the post.';
          return fail('validation_failed', friendlyLimit(msg));
        }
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

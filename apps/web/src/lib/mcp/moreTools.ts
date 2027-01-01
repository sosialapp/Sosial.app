import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { X_INBOX } from '@/lib/xInbox';
import { NO_CHANNEL_ACCESS, channelAllowed, channelLimit, type ChannelLimit } from '@/lib/chatAccess';
import { getFreePlan } from '@/lib/billing/freePlan';
import { FREE_ANALYTICS_DAYS } from '@/lib/freePlan';
import { getEntitlement } from '@/lib/billing/entitlement';
import { FREE_AUTO_REPLY, validateRuleInput, type RuleInput } from '@/lib/autoReply';
import { addStats, emptyTotals, engagementRate, interactionsOf, isYoutube, DAY_MS } from '@/lib/analyticsMath';
import { revalidatePath, revalidateTag } from 'next/cache';
import { BLOCK_KINDS } from '@/lib/linkBlocks';
import { LINK_BLOCK_LIMIT } from '@/lib/linkPage';
import { addBlock, deleteBlock, listBlocks, listPages, saveOrder, updateBlock, updatePage, type BlockDraft } from '@/lib/linkPageClient';
import { linkPageTag } from '@/lib/linkPageServer';
import { ok, fail } from './respond';

/**
 * MCP tools beyond posting (p258): analytics and comment/DM auto-replies.
 * Same contract as tools.ts: scope-gated in server.ts, every call goes through
 * the shared guard (rate limit + posting mode), service-layer rules reused
 * (validateRuleInput, the free plan's rule cap, new rules start as dry runs).
 */

type Guard = (
  tool: string,
  args: object,
  opts: { destructive?: boolean; write?: boolean; summary: () => Promise<string> | string },
) => Promise<{ blocked?: ReturnType<typeof fail> } & Record<string, unknown>>;

const RULE_COLUMNS =
  'id,name,enabled,dry_run,scope,channel_id,match_mode,keywords,keyword_mode,' +
  'reply_text,delay_seconds,max_age_minutes,daily_cap,per_post_cap,cooldown_minutes,' +
  'first_reply_only,comment_action,dm_text,dm_delay_seconds,dm_variants,reply_variants,escalate_keywords,priority,created_at,updated_at';

const REPLY_PROVIDERS = [
  'facebook', 'instagram', 'threads', 'mastodon', 'bluesky', 'youtube', 'linkedin',
  'telegram', 'vk', 'wordpress', 'hashnode', 'gmb', 'tiktok_business',
  ...(X_INBOX ? ['x'] : []),
];

const AnalyticsShape = z.object({
  days: z.number().int().min(1).max(365).optional().describe('How many days back to report (default 30, max 365).'),
  channel_id: z.string().uuid().optional().describe('Only this channel (from get_channels). Default: every channel.'),
});

const SaveRuleShape = z.object({
  id: z.string().uuid().optional().describe('Rule id from list_auto_replies to edit it. Omit to create a new rule.'),
  name: z.string().min(1).max(80).describe('A short name for the rule.'),
  keywords: z.array(z.string().min(1).max(100)).min(1).max(50).describe('Words or phrases that trigger the reply.'),
  reply_text: z.string().min(1).max(5000).describe('The reply to send.'),
  reply_variants: z.array(z.string().min(1).max(5000)).max(4).optional().describe(
    'Up to 4 extra replies. Sosial picks one of reply_text + these at random, fairly, so replies do not all look the same.',
  ),
  scope: z.enum(['comments', 'messages', 'both']).optional().describe('Reply to comments, DMs or both (default comments).'),
  channel_id: z.string().uuid().optional().describe('Only on this channel. Default: every channel that supports replies.'),
  match_mode: z.enum(['word', 'contains', 'exact']).optional().describe('word (default): whole words; contains: anywhere; exact: the whole text.'),
  keyword_mode: z.enum(['any', 'all']).optional().describe('Fire when any keyword matches (default) or only when all do.'),
  delay_seconds: z.number().int().min(10).max(3600).optional().describe('Wait before replying (default 60; free plan minimum 30).'),
  comment_action: z.enum(['reply', 'dm', 'both']).optional().describe(
    'Comments only: reply in public (default), DM the commenter with reply_text, or both (public reply_text plus a separate dm_text DM).',
  ),
  dm_text: z.string().min(1).max(5000).optional().describe('With comment_action both: the DM sent to the person who commented. Required for both.'),
  dm_delay_seconds: z.number().int().min(10).max(3600).optional().describe('With comment_action both: wait before the DM (default: same as delay_seconds).'),
  dm_variants: z.array(z.string().min(1).max(5000)).max(4).optional().describe(
    'With comment_action both: up to 4 extra DM replies. Sosial picks one of dm_text + these at random for the DM.',
  ),
  daily_cap: z.number().int().min(1).max(1000).optional().describe('Most replies per day from this rule (default 50).'),
  first_reply_only: z.boolean().optional().describe('Only reply to a person once.'),
  enabled: z.boolean().optional().describe('Rule on or off (default on).'),
  live: z.boolean().optional().describe(
    'true: really send replies. false (default for new rules): dry run, Sosial only logs what it would send.',
  ),
  priority: z.number().int().min(-100).max(100).optional().describe('Higher runs first when several rules match.'),
});

const SettingsShape = z.object({
  paused: z.boolean().optional().describe('true stops every auto-reply rule without deleting anything.'),
  dry_run: z.boolean().optional().describe('true makes every rule log-only; false lets live rules send.'),
});


const PageId = z.string().uuid().describe('Link page id from list_link_pages.');
const UpdatePageShape = z.object({
  page_id: PageId,
  title: z.string().max(80).optional().describe('Name shown at the top of the page.'),
  bio: z.string().max(300).optional().describe('Short bio under the name.'),
  published: z.boolean().optional().describe('false hides the whole page from visitors.'),
  show_latest_posts: z.boolean().optional().describe('Show the latest posts on the page.'),
});
const SaveBlockShape = z.object({
  page_id: PageId,
  block_id: z.string().uuid().optional().describe('Block id from list_link_pages to edit it. Omit to add a new block at the end.'),
  kind: z.enum(BLOCK_KINDS).describe(
    'link: a button. product: a shop item (price, and a buy link or data.sell to sell on the page). header: a section title. ' +
    'social: a profile icon. embed/video: a player from a URL. faq/dropdown: questions and answers in data.items. image, banner, collection, flip, form, map, countdown: as in the editor. ' +
    'A sliding banner: kind banner with data { look: "slides", slides: [{ media_id, title?, url? }], auto?: true, cta?, pin?: "top" }.',
  ),
  title: z.string().max(120).describe('Button or block text.'),
  subtitle: z.string().max(300).optional(),
  url: z.string().max(2000).optional().describe('https:// link the block opens (required for link, social, embed, video).'),
  price: z.string().max(40).optional().describe('Product price as shown, e.g. RM49.'),
  data: z.record(z.string(), z.unknown()).optional().describe('Kind-specific settings, as list_link_pages shows them for existing blocks.'),
  visible: z.boolean().optional().describe('false hides the block without deleting it.'),
});

/* ---------------------------------- ideas, templates, tones (library_items) */

type LibKind = 'idea' | 'template' | 'voice';
const newId = (k: LibKind) => `${k[0]}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function listLib(admin: SupabaseClient, workspaceId: string, kind: LibKind, limit = 100) {
  const { data } = await admin.from('library_items').select('client_id, title, data, updated_at')
    .eq('workspace_id', workspaceId).eq('kind', kind).is('deleted_at', null)
    .order('updated_at', { ascending: false }).limit(limit);
  return (data ?? []) as { client_id: string; title: string | null; data: Record<string, unknown> | null; updated_at: string }[];
}

/** Same row the app's library sync writes (lib/librarySync), so it shows in the app. */
async function putLib(admin: SupabaseClient, workspaceId: string, kind: LibKind, id: string, title: string, data: Record<string, unknown>) {
  const now = Date.now();
  const { error } = await admin.from('library_items').upsert(
    { workspace_id: workspaceId, client_id: id, kind, title, data: { ...data, _origin: 'web', _updatedAt: now }, deleted_at: null },
    { onConflict: 'workspace_id,client_id' },
  );
  return !error;
}

async function dropLib(admin: SupabaseClient, workspaceId: string, kind: LibKind, id: string) {
  const { data } = await admin.from('library_items').update({ deleted_at: new Date().toISOString(), data: { _origin: 'web', _updatedAt: Date.now() } })
    .eq('workspace_id', workspaceId).eq('kind', kind).eq('client_id', id).is('deleted_at', null).select('client_id');
  return !!data?.length;
}

const text = (v: unknown) => (typeof v === 'string' ? v : '');

export function extraTools(opts: {
  admin: SupabaseClient;
  workspaceId: string;
  /** The person's real role in the team (not the posting-mode role). */
  role: string;
  userId: string;
  guard: Guard;
  /** Set by the pay as you go API, whose keys can be limited to some customers. */
  channels?: ChannelLimit;
}) {
  const { admin, workspaceId, role, userId, guard } = opts;
  const isAdmin = role === 'owner' || role === 'admin';
  const adminOnly = () => fail('forbidden', 'Only team owners and admins can change auto-replies.');

  return {
    get_analytics: {
      scope: 'analytics:read' as const,
      destructive: false,
      shape: AnalyticsShape,
      summaryText:
        'Performance report: per channel, followers now and the change over the period, how many posts went out (from Sosial and made directly on the network), ' +
        'likes, comments, shares, saves, clicks, views and engagement rate, plus the top posts and new comments received. YouTube channels are reported on their own, with YouTube\'s own counts only: never add them to other channels. Use it to see what works and plan content.',
      run: async (args: z.infer<typeof AnalyticsShape>) => {
        const g = await guard('get_analytics', args, { summary: () => 'Read analytics' });
        if (g.blocked) return g.blocked;
        const only = opts.channels === undefined ? await channelLimit(admin, workspaceId, userId) : opts.channels;
        if (args.channel_id && !channelAllowed(only, args.channel_id)) return fail('forbidden', NO_CHANNEL_ACCESS);
        // Free plan (p324): totals for the last 7 days, no top posts.
        const basic = (await getFreePlan(workspaceId)).active;
        const days = basic ? FREE_ANALYTICS_DAYS : (args.days ?? 30);
        const since = new Date(Date.now() - days * DAY_MS);
        const sinceIso = since.toISOString();
        const sinceDay = sinceIso.slice(0, 10);

        let chq = admin
          .from('connected_channels')
          .select('id, provider, handle, display_name, status')
          .eq('workspace_id', workspaceId)
          .neq('status', 'revoked');
        if (args.channel_id) chq = chq.eq('id', args.channel_id);
        else if (only) chq = chq.in('id', only);
        const { data: chRows } = await chq;
        const channels = ((chRows ?? []) as { id: string; provider: string; handle: string | null; display_name: string | null; status: string }[]).filter((c) => c.provider !== 'whatsapp');
        if (!channels.length) return fail('not_found', args.channel_id ? 'No such channel in this team. Call get_channels.' : only ? NO_CHANNEL_ACCESS : 'No channels connected yet.');
        const ids = channels.map((c) => c.id);

        const [stats, history, targets, native, comments] = await Promise.all([
          admin.from('channel_stats').select('channel_id, followers').eq('workspace_id', workspaceId).in('channel_id', ids),
          admin.from('channel_stats_history').select('channel_id, followers, captured_on').eq('workspace_id', workspaceId)
            .in('channel_id', ids).gte('captured_on', sinceDay).order('captured_on', { ascending: true }),
          admin.from('post_targets').select('post_id, channel_id, provider, remote_url, sent_at').in('channel_id', ids)
            .eq('status', 'sent').gte('sent_at', sinceIso).limit(2000),
          admin.from('channel_posts').select('id, channel_id, provider, url, body, posted_at, likes, comments, shares, saves, clicks, views')
            .eq('workspace_id', workspaceId).in('channel_id', ids).is('post_target_id', null).is('deleted_at', null)
            .gte('posted_at', sinceIso).limit(2000),
          admin.from('comments').select('channel_id', { count: 'exact', head: false }).eq('workspace_id', workspaceId)
            .in('channel_id', ids).eq('is_own', false).gte('created_at', sinceIso).limit(5000),
        ]);

        const sent = (targets.data ?? []) as { post_id: string; channel_id: string; provider: string; remote_url: string | null; sent_at: string }[];
        const postIds = [...new Set(sent.map((t) => t.post_id))];
        const [{ data: pstats }, { data: posts }] = postIds.length
          ? await Promise.all([
              admin.from('post_stats').select('post_id, channel_id, likes, comments, shares, saves, clicks, views').eq('workspace_id', workspaceId).in('post_id', postIds),
              admin.from('posts').select('id, title, body').in('id', postIds),
            ])
          : [{ data: [] }, { data: [] }];
        const postText = new Map(((posts ?? []) as { id: string; title: string | null; body: string | null }[]).map((p) => [p.id, (p.title || p.body || '').slice(0, 140)]));

        type Row = { likes?: number | null; comments?: number | null; shares?: number | null; saves?: number | null; clicks?: number | null; views?: number | null };
        const top: { source: 'sosial' | 'native'; id: string; channel_id: string; provider: string; text: string; url: string | null; date: string; interactions: number; views: number | null }[] = [];
        // YouTube's API rules (lib/analyticsMath): no totals with other channels, no score of our own.
        const topVideos: typeof top = [];
        const per = new Map(channels.map((c) => [c.id, { totals: emptyTotals(), posts: 0, comments_received: 0 }]));

        for (const t of sent) {
          const p = per.get(t.channel_id);
          if (!p) continue;
          p.posts += 1;
          const list = isYoutube(t.provider) ? topVideos : top;
          const s = ((pstats ?? []) as (Row & { post_id: string; channel_id: string })[]).find((r) => r.post_id === t.post_id && r.channel_id === t.channel_id);
          if (s) addStats(p.totals, s);
          list.push({ source: 'sosial', id: t.post_id, channel_id: t.channel_id, provider: t.provider, text: postText.get(t.post_id) ?? '', url: t.remote_url, date: t.sent_at, interactions: interactionsOf(s), views: s?.views ?? null });
        }
        for (const n of (native.data ?? []) as (Row & { id: string; channel_id: string; provider: string; url: string | null; body: string | null; posted_at: string })[]) {
          const p = per.get(n.channel_id);
          if (!p) continue;
          p.posts += 1;
          addStats(p.totals, n);
          (isYoutube(n.provider) ? topVideos : top).push({ source: 'native', id: n.id, channel_id: n.channel_id, provider: n.provider, text: (n.body ?? '').slice(0, 140), url: n.url, date: n.posted_at, interactions: interactionsOf(n), views: n.views ?? null });
        }
        for (const c of (comments.data ?? []) as { channel_id: string }[]) {
          const p = per.get(c.channel_id);
          if (p) p.comments_received += 1;
        }

        const followersNow = new Map(((stats.data ?? []) as { channel_id: string; followers: number | null }[]).map((s) => [s.channel_id, s.followers]));
        const firstSeen = new Map<string, number | null>();
        for (const h of (history.data ?? []) as { channel_id: string; followers: number | null }[]) {
          if (!firstSeen.has(h.channel_id)) firstSeen.set(h.channel_id, h.followers);
        }

        const youtube = channels.filter((c) => isYoutube(c.provider)).map((c) => {
          const p = per.get(c.id)!;
          const now = followersNow.get(c.id) ?? null;
          const then = firstSeen.get(c.id) ?? null;
          const mine = topVideos.filter((v) => v.channel_id === c.id);
          const row = {
            channel_id: c.id,
            provider: c.provider,
            name: c.display_name || c.handle || c.provider,
            status: c.status,
            subscribers: now,
            videos: p.posts,
            views: p.totals.views,
            likes: p.totals.likes,
            comments: p.totals.comments,
          };
          if (basic) return row;
          return {
            ...row,
            subscribers_change: now != null && then != null ? now - then : null,
            comments_received: p.comments_received,
            top_videos: mine.sort((a, b) => (b.views ?? 0) - (a.views ?? 0)).slice(0, 5).map(({ source, id, text, url, date, views }) => ({ source, id, text, url, date, views })),
          };
        });
        const report = channels.filter((c) => !isYoutube(c.provider)).map((c) => {
          const p = per.get(c.id)!;
          const now = followersNow.get(c.id) ?? null;
          const then = firstSeen.get(c.id) ?? null;
          const interactions = interactionsOf(p.totals);
          const rate = engagementRate(p.posts ? interactions / p.posts : 0, now);
          return {
            channel_id: c.id,
            provider: c.provider,
            name: c.display_name || c.handle || c.provider,
            status: c.status,
            followers: now,
            followers_change: now != null && then != null ? now - then : null,
            posts: p.posts,
            ...p.totals,
            interactions,
            engagement_rate_per_post_pct: rate == null ? null : Math.round(rate * 100) / 100,
            comments_received: p.comments_received,
          };
        });

        top.sort((a, b) => b.interactions - a.interactions || (b.views ?? 0) - (a.views ?? 0));
        return ok({
          period: { days, since: sinceIso, until: new Date().toISOString() },
          channels: basic ? report.map(({ channel_id, provider, name, status, followers, posts }) => ({ channel_id, provider, name, status, followers, posts })) : report,
          ...(basic
            ? {
                totals: report.reduce(
                  (a, r) => ({ posts: a.posts + r.posts, likes: a.likes + r.likes, comments: a.comments + r.comments, shares: a.shares + r.shares, interactions: a.interactions + r.interactions }),
                  { posts: 0, likes: 0, comments: 0, shares: 0, interactions: 0 },
                ),
                plan_note: 'The Free plan covers the last 7 days in total. Results per channel, top posts and longer periods are on paid plans.',
              }
            : { top_posts: top.slice(0, 10) }),
          ...(youtube.length ? { youtube, youtube_note: 'Each YouTube channel on its own, as YouTube counts it. Never add these numbers to other networks or to another YouTube channel, and never make a rate or score from them.' } : {}),
          note: 'Stats are refreshed from each network a few times a day. Networks that share no numbers show 0.',
        });
      },
    },

    /* -------------------------------------------- link in bio + shop (p258) */

    list_link_pages: {
      scope: 'posts:read' as const,
      destructive: false,
      shape: {},
      summaryText:
        'List the link-in-bio pages (also forms and shops): handle, public address, title, bio, whether it is published, and every block (buttons, products, headers, embeds...) of the draft, in order. ' +
        'Edits change the draft; publish_link_page makes them live.',
      run: async () => {
        const g = await guard('list_link_pages', {}, { summary: () => 'List link pages' });
        if (g.blocked) return g.blocked;
        try {
          const pages = await listPages(admin, workspaceId);
          const out = await Promise.all(pages.map(async (p) => ({
            id: p.id,
            handle: p.handle,
            url: `/u/${p.handle}`,
            title: p.title,
            bio: p.bio,
            published: p.published,
            show_latest_posts: p.show_latest_posts,
            blocks: (await listBlocks(admin, workspaceId, p.id)).map((b) => ({
              id: b.id, kind: b.kind, title: b.title, subtitle: b.subtitle, url: b.url, price: b.price, visible: b.visible, data: b.data,
            })),
          })));
          return ok({ pages: out, note: 'url is relative to the Sosial site.' });
        } catch {
          return fail('internal_error', 'Could not load link pages.');
        }
      },
    },

    update_link_page: {
      scope: 'posts:write' as const,
      destructive: false,
      shape: UpdatePageShape,
      summaryText: 'Change a link page\u2019s title, bio, latest-posts setting, or hide/show it. Title and bio go live with publish_link_page.',
      run: async (args: z.infer<typeof UpdatePageShape>) => {
        const g = await guard('update_link_page', args, { write: true, summary: () => `Edit link page ${args.page_id.slice(0, 8)}` });
        if (g.blocked) return g.blocked;
        const { page_id, ...patch } = args;
        const clean = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
        if (!Object.keys(clean).length) return fail('validation_failed', 'Send at least one of title, bio, published, show_latest_posts.');
        try {
          const page = await updatePage(admin, workspaceId, page_id, clean);
          return ok({ page: { id: page.id, handle: page.handle, title: page.title, bio: page.bio, published: page.published } });
        } catch (e) {
          return fail('validation_failed', e instanceof Error ? e.message : 'Could not update the page.');
        }
      },
    },

    save_link_block: {
      scope: 'posts:write' as const,
      destructive: false,
      shape: SaveBlockShape,
      summaryText:
        'Add or edit a block on a link page: a link button, a shop product, a header, a social icon, an embed and more. Changes the draft; publish_link_page makes it live.',
      run: async (args: z.infer<typeof SaveBlockShape>) => {
        const g = await guard('save_link_block', args, { write: true, summary: () => `${args.block_id ? 'Edit' : 'Add'} ${args.kind} “${args.title}”` });
        if (g.blocked) return g.blocked;
        const { data: page } = await admin.from('link_pages').select('id').eq('id', args.page_id).eq('workspace_id', workspaceId).maybeSingle();
        if (!page) return fail('not_found', 'No link page with that id. Call list_link_pages.');
        const draft = {
          kind: args.kind, title: args.title, subtitle: args.subtitle, url: args.url ?? null, price: args.price,
          data: args.data as BlockDraft['data'], visible: args.visible,
        } as BlockDraft;
        try {
          if (args.block_id) {
            const { data: cur } = await admin.from('link_blocks').select('id, media_id, media2_id, layout, style').eq('id', args.block_id).eq('page_id', args.page_id).is('deleted_at', null).maybeSingle();
            if (!cur) return fail('not_found', 'No block with that id on this page. Call list_link_pages.');
            const c = cur as { media_id: string | null; media2_id: string | null; layout?: BlockDraft['layout']; style?: BlockDraft['style'] };
            const block = await updateBlock(admin, workspaceId, args.block_id, { ...draft, media_id: c.media_id, media2_id: c.media2_id, layout: c.layout, style: c.style });
            return ok({ block, note: 'Saved to the draft. Call publish_link_page to make it live.' });
          }
          const existing = await listBlocks(admin, workspaceId, args.page_id);
          if (existing.length >= LINK_BLOCK_LIMIT) return fail('validation_failed', `A page holds up to ${LINK_BLOCK_LIMIT} blocks. Remove one first.`);
          const block = await addBlock(admin, workspaceId, args.page_id, existing.length, draft);
          return ok({ block, note: 'Added to the draft. Call publish_link_page to make it live.' });
        } catch (e) {
          return fail('validation_failed', e instanceof Error ? e.message : 'Could not save the block.');
        }
      },
    },

    delete_link_block: {
      scope: 'posts:write' as const,
      destructive: true,
      shape: { block_id: z.string().uuid().describe('Block id from list_link_pages.') },
      summaryText: 'Remove a block from a link page draft. It disappears from the live page at the next publish_link_page.',
      run: async (args: { block_id: string }) => {
        const g = await guard('delete_link_block', args, { write: true, summary: () => `Remove link block ${args.block_id.slice(0, 8)}` });
        if (g.blocked) return g.blocked;
        try {
          await deleteBlock(admin, workspaceId, args.block_id);
          return ok({ removed: true });
        } catch {
          return fail('not_found', 'Could not remove that block. Call list_link_pages.');
        }
      },
    },

    reorder_link_blocks: {
      scope: 'posts:write' as const,
      destructive: false,
      shape: { page_id: PageId, block_ids: z.array(z.string().uuid()).min(1).max(50).describe('Every block id of the page, in the new order.') },
      summaryText: 'Put a link page\u2019s blocks in a new order (draft).',
      run: async (args: { page_id: string; block_ids: string[] }) => {
        const g = await guard('reorder_link_blocks', args, { write: true, summary: () => 'Reorder link blocks' });
        if (g.blocked) return g.blocked;
        const have = new Set((await listBlocks(admin, workspaceId, args.page_id)).map((b) => b.id));
        if (args.block_ids.some((id) => !have.has(id))) return fail('validation_failed', 'Every id must be a block on this page. Call list_link_pages.');
        await saveOrder(admin, workspaceId, args.block_ids);
        return ok({ ordered: args.block_ids.length });
      },
    },

    publish_link_page: {
      scope: 'posts:write' as const,
      destructive: false,
      shape: { page_id: PageId },
      summaryText: 'Make a link page\u2019s draft live: visitors see the new version at once. Earlier versions stay restorable in Sosial.',
      run: async (args: { page_id: string }) => {
        const g = await guard('publish_link_page', args, { write: true, summary: () => `Publish link page ${args.page_id.slice(0, 8)}` });
        if (g.blocked) return g.blocked;
        const { data: page } = await admin.from('link_pages').select('handle').eq('id', args.page_id).eq('workspace_id', workspaceId).maybeSingle();
        const handle = (page as { handle: string } | null)?.handle;
        if (!handle) return fail('not_found', 'No link page with that id. Call list_link_pages.');
        // Same steps as link_page_publish (p186), which checks a signed-in session.
        const { data: doc, error: dErr } = await admin.rpc('link_page_doc', { p_page_id: args.page_id });
        if (dErr || !doc) return fail('internal_error', 'Could not build the page. Try again.');
        const { data: last } = await admin.from('link_page_releases').select('version').eq('page_id', args.page_id).order('version', { ascending: false }).limit(1).maybeSingle();
        const version = ((last as { version: number } | null)?.version ?? 0) + 1;
        const { error } = await admin.from('link_page_releases').insert({ page_id: args.page_id, workspace_id: workspaceId, version, doc, published_by: userId });
        if (error) return fail('internal_error', 'Could not publish. Try again.');
        await admin.from('link_blocks').delete().eq('page_id', args.page_id).not('deleted_at', 'is', null);
        try {
          revalidateTag(linkPageTag(handle));
          revalidatePath(`/u/${handle}`);
        } catch {
          /* the cache refreshes on its own shortly */
        }
        return ok({ version, url: `/u/${handle}` });
      },
    },

    /* ---------------------------------------- ideas, templates, tones (p259) */

    list_ideas: {
      scope: 'posts:read' as const,
      destructive: false,
      shape: {},
      summaryText: 'List saved post ideas (title, text, thread parts), newest first. The same Ideas list as in Sosial.',
      run: async () => {
        const g = await guard('list_ideas', {}, { summary: () => 'List ideas' });
        if (g.blocked) return g.blocked;
        const rows = await listLib(admin, workspaceId, 'idea');
        return ok({ ideas: rows.map((r) => ({ id: r.client_id, title: text(r.data?.title) || r.title || '', body: text(r.data?.body), thread: Array.isArray(r.data?.thread) ? r.data?.thread : undefined, updated_at: r.updated_at })) });
      },
    },

    save_idea: {
      scope: 'posts:write' as const,
      destructive: false,
      shape: {
        id: z.string().max(60).optional().describe('Idea id from list_ideas to edit it. Omit to add one.'),
        title: z.string().min(1).max(200),
        body: z.string().max(10000).describe('The post text of the idea.'),
        thread: z.array(z.string().max(10000)).max(20).optional().describe('Extra parts when the idea is a thread.'),
      },
      summaryText: 'Save a post idea to the Ideas list in Sosial, to post or turn into a post later.',
      run: async (args: { id?: string; title: string; body: string; thread?: string[] }) => {
        const g = await guard('save_idea', args, { write: true, summary: () => `Save idea “${args.title}”` });
        if (g.blocked) return g.blocked;
        const id = args.id ?? newId('idea');
        const ok2 = await putLib(admin, workspaceId, 'idea', id, args.title, { id, title: args.title, body: args.body, ...(args.thread?.length ? { thread: args.thread } : {}), createdAt: Date.now() });
        return ok2 ? ok({ id }) : fail('internal_error', 'Could not save the idea.');
      },
    },

    delete_idea: {
      scope: 'posts:write' as const,
      destructive: true,
      shape: { id: z.string().max(60).describe('Idea id from list_ideas.') },
      summaryText: 'Remove an idea from the Ideas list.',
      run: async (args: { id: string }) => {
        const g = await guard('delete_idea', args, { write: true, summary: () => 'Delete idea' });
        if (g.blocked) return g.blocked;
        return (await dropLib(admin, workspaceId, 'idea', args.id)) ? ok({ deleted: true }) : fail('not_found', 'No idea with that id. Call list_ideas.');
      },
    },

    list_templates: {
      scope: 'posts:read' as const,
      destructive: false,
      shape: {},
      summaryText: 'List saved post templates (reusable text with placeholders), newest first.',
      run: async () => {
        const g = await guard('list_templates', {}, { summary: () => 'List templates' });
        if (g.blocked) return g.blocked;
        const rows = await listLib(admin, workspaceId, 'template');
        return ok({ templates: rows.map((r) => ({ id: r.client_id, name: text(r.data?.name) || r.title || 'Template', title: text(r.data?.title), body: text(r.data?.body), updated_at: r.updated_at })) });
      },
    },

    save_template: {
      scope: 'posts:write' as const,
      destructive: false,
      shape: {
        id: z.string().max(60).optional().describe('Template id from list_templates to edit it. Omit to add one.'),
        name: z.string().min(1).max(80),
        title: z.string().max(200).optional(),
        body: z.string().min(1).max(10000),
      },
      summaryText: 'Save a reusable post template in Sosial.',
      run: async (args: { id?: string; name: string; title?: string; body: string }) => {
        const g = await guard('save_template', args, { write: true, summary: () => `Save template “${args.name}”` });
        if (g.blocked) return g.blocked;
        const id = args.id ?? newId('template');
        const ok2 = await putLib(admin, workspaceId, 'template', id, args.name, { id, name: args.name, title: args.title ?? '', body: args.body, createdAt: Date.now() });
        return ok2 ? ok({ id }) : fail('internal_error', 'Could not save the template.');
      },
    },

    delete_template: {
      scope: 'posts:write' as const,
      destructive: true,
      shape: { id: z.string().max(60).describe('Template id from list_templates.') },
      summaryText: 'Remove a saved template.',
      run: async (args: { id: string }) => {
        const g = await guard('delete_template', args, { write: true, summary: () => 'Delete template' });
        if (g.blocked) return g.blocked;
        return (await dropLib(admin, workspaceId, 'template', args.id)) ? ok({ deleted: true }) : fail('not_found', 'No template with that id. Call list_templates.');
      },
    },

    list_brand_voices: {
      scope: 'posts:read' as const,
      destructive: false,
      shape: {},
      summaryText:
        'The team\u2019s saved writing tones (brand voices): a name and a sample of how they write. Read these before writing, and match the tone and language. ' +
        'For more examples of their real voice, read list_channel_posts and the content bank.',
      run: async () => {
        const g = await guard('list_brand_voices', {}, { summary: () => 'List brand voices' });
        if (g.blocked) return g.blocked;
        const rows = await listLib(admin, workspaceId, 'voice', 12);
        return ok({ voices: rows.map((r) => ({ id: r.client_id, name: text(r.data?.name) || r.title || 'My tone', sample: text(r.data?.sample) })) });
      },
    },

    save_brand_voice: {
      scope: 'posts:write' as const,
      destructive: false,
      shape: {
        id: z.string().max(60).optional().describe('Voice id from list_brand_voices to edit it. Omit to add one.'),
        name: z.string().min(1).max(40).describe('e.g. "Casual Malay" or "Shop announcements".'),
        sample: z.string().min(1).max(2000).describe('How they write: a description of the tone plus a few example sentences in their language.'),
      },
      summaryText: 'Save a writing tone (brand voice) you learned from their posts, so Sosial\u2019s AI writer and other agents use it too.',
      run: async (args: { id?: string; name: string; sample: string }) => {
        const g = await guard('save_brand_voice', args, { write: true, summary: () => `Save brand voice “${args.name}”` });
        if (g.blocked) return g.blocked;
        const id = args.id ?? newId('voice');
        const ok2 = await putLib(admin, workspaceId, 'voice', id, args.name, { name: args.name, sample: args.sample });
        return ok2 ? ok({ id }) : fail('internal_error', 'Could not save the voice.');
      },
    },

    list_auto_replies: {
      scope: 'comments:read' as const,
      destructive: false,
      shape: {},
      summaryText:
        'List the auto-reply rules (keyword-triggered replies to comments and DMs), the master switches (paused, dry run) and the channels that support replies.',
      run: async () => {
        const g = await guard('list_auto_replies', {}, { summary: () => 'List auto-replies' });
        if (g.blocked) return g.blocked;
        const [settings, rules, channels, ent] = await Promise.all([
          admin.from('auto_reply_settings').select('paused, dry_run').eq('workspace_id', workspaceId).maybeSingle(),
          admin.from('auto_reply_rules').select(RULE_COLUMNS).eq('workspace_id', workspaceId)
            .order('priority', { ascending: false }).order('created_at', { ascending: true }),
          admin.from('connected_channels').select('id, provider, handle, display_name').eq('workspace_id', workspaceId)
            .eq('status', 'connected').in('provider', REPLY_PROVIDERS),
          getEntitlement(workspaceId),
        ]);
        if (rules.error) return fail('internal_error', 'Could not load auto-replies.');
        return ok({
          settings: settings.data ?? { paused: false, dry_run: false },
          rules: rules.data ?? [],
          channels: channels.data ?? [],
          plan: ent.plan,
          free_rule_limit: ent.plan === 'free' ? FREE_AUTO_REPLY.rules : null,
        });
      },
    },

    save_auto_reply: {
      scope: 'comments:write' as const,
      destructive: false,
      shape: SaveRuleShape,
      summaryText:
        'Create or edit an auto-reply rule: when a comment or DM contains the keywords, Sosial replies with reply_text as the channel. ' +
        'New rules start as a dry run (logged, not sent) unless live is true.',
      run: async (args: z.infer<typeof SaveRuleShape>) => {
        const g = await guard('save_auto_reply', args, {
          write: true,
          summary: () => `${args.id ? 'Edit' : 'Create'} auto-reply “${args.name}”${args.live ? ' (live)' : ''}: ${args.keywords.join(', ')} → ${args.reply_text.slice(0, 200)}`,
        });
        if (g.blocked) return g.blocked;
        if (!isAdmin) return adminOnly();
        // Editing keeps every field the call leaves out (validateRuleInput would
        // otherwise reset them to defaults).
        let base: Record<string, unknown> = {};
        if (args.id) {
          const { data: cur } = await admin.from('auto_reply_rules').select(RULE_COLUMNS).eq('id', args.id).eq('workspace_id', workspaceId).maybeSingle();
          if (!cur) return fail('not_found', 'No rule with that id. Call list_auto_replies.');
          base = cur as unknown as Record<string, unknown>;
        }
        const given = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));
        const input = { ...base, ...given, scope: args.scope ?? base.scope, dry_run: args.live === undefined ? base.dry_run : !args.live } as unknown as RuleInput;
        const parsed = validateRuleInput(input);
        if (!parsed.ok) return fail('validation_failed', parsed.error);
        if (parsed.value.channel_id) {
          const { data: ch } = await admin.from('connected_channels').select('id').eq('id', parsed.value.channel_id).eq('workspace_id', workspaceId).maybeSingle();
          if (!ch) return fail('channel_not_connected', 'That channel is not in this team. Call list_auto_replies for the channels that support replies.');
        }
        if (args.id) {
          const value = { ...parsed.value } as Record<string, unknown>;
          const { data, error } = await admin.from('auto_reply_rules').update(value).eq('id', args.id).eq('workspace_id', workspaceId).select(RULE_COLUMNS).maybeSingle();
          if (error) return fail('validation_failed', 'Could not update the rule.');
          if (!data) return fail('not_found', 'No rule with that id. Call list_auto_replies.');
          return ok({ rule: data });
        }
        const ent = await getEntitlement(workspaceId);
        if (ent.plan === 'free') {
          const { count } = await admin.from('auto_reply_rules').select('id', { count: 'exact', head: true }).eq('workspace_id', workspaceId);
          if ((count ?? 0) >= FREE_AUTO_REPLY.rules) {
            return fail('forbidden', `The free plan includes ${FREE_AUTO_REPLY.rules} auto-reply rules. Upgrade for more, or edit an existing rule.`);
          }
        }
        const { data, error } = await admin
          .from('auto_reply_rules')
          .insert({ ...parsed.value, dry_run: args.live !== true, workspace_id: workspaceId, created_by: userId })
          .select(RULE_COLUMNS)
          .single();
        if (error || !data) return fail('validation_failed', 'Could not save the rule. Check the keywords and reply.');
        return ok({ rule: data, note: args.live ? undefined : 'Dry run: Sosial logs what it would reply. Save again with live: true to start sending.' });
      },
    },

    delete_auto_reply: {
      scope: 'comments:write' as const,
      destructive: true,
      shape: { id: z.string().uuid().describe('Rule id from list_auto_replies.') },
      summaryText: 'Delete an auto-reply rule. Replies it already queued are cancelled.',
      run: async (args: { id: string }) => {
        const g = await guard('delete_auto_reply', args, { write: true, summary: () => `Delete auto-reply rule ${args.id.slice(0, 8)}` });
        if (g.blocked) return g.blocked;
        if (!isAdmin) return adminOnly();
        const { data, error } = await admin.from('auto_reply_rules').delete().eq('id', args.id).eq('workspace_id', workspaceId).select('id');
        if (error) return fail('internal_error', 'Could not delete the rule.');
        if (!data?.length) return fail('not_found', 'No rule with that id. Call list_auto_replies.');
        return ok({ deleted: true });
      },
    },

    set_auto_replies: {
      scope: 'comments:write' as const,
      destructive: false,
      shape: SettingsShape,
      summaryText: 'Master switches for auto-replies: pause every rule, or put the whole team in dry-run (log only) mode, or turn them back on.',
      run: async (args: z.infer<typeof SettingsShape>) => {
        const g = await guard('set_auto_replies', args, { write: true, summary: () => `Auto-replies: ${JSON.stringify(args)}` });
        if (g.blocked) return g.blocked;
        if (!isAdmin) return adminOnly();
        const patch: Record<string, unknown> = { workspace_id: workspaceId };
        if (typeof args.paused === 'boolean') patch.paused = args.paused;
        if (typeof args.dry_run === 'boolean') patch.dry_run = args.dry_run;
        if (Object.keys(patch).length === 1) return fail('validation_failed', 'Send paused and/or dry_run.');
        const { data, error } = await admin.from('auto_reply_settings').upsert(patch, { onConflict: 'workspace_id' }).select('paused, dry_run').single();
        if (error || !data) return fail('internal_error', 'Could not save the settings.');
        return ok({ settings: data });
      },
    },
  };
}

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { createMcpTools, type McpTools } from './tools';
import { ok, fail, withLogging } from './respond';
import type { TeamRef } from '@/lib/teamAccess';
import { POSTING_MODE_INFO, type PostingMode } from '@/lib/postingMode';

/**
 * MCP server assembly: registers each tool with its scope requirement and
 * plainly-worded side-effect description (the anti-footgun contract), then
 * wraps every run with logging + the stable response envelope.
 *
 * Scope model (least privilege, server-enforced):
 *   posts:read      get_post, get_scheduled_posts, resources
 *   posts:write     create_post (drafts), update_post, upload_media (library)
 *   posts:schedule  schedule_post, unschedule_post
 *   posts:delete    delete_post (off by default on MCP keys; OAuth grants it, with confirmation)
 *   channels:read   get_channels, get_channel_status
 *   media:read      get_media
 *   comments:read   list_comments, list_mentions (p251)
 *   comments:write  reply_to_comment, hide_comment
 *   messages:read   list_conversations, list_messages (p248), get_message_request (p251)
 *   messages:write  reply_to_message (p248), dm_commenter, start_conversation (p251)
 *   posts:read      also list_channel_posts: latest 50 per channel, made in Sosial or not
 *   posts:delete    also delete_channel_post: delete one of those on the network
 *   bank:read       list_content_banks, search_content_bank, read_content_bank
 *   bank:write      add_to_content_bank (notes only; the plan's item cap applies)
 *   analytics:read  get_analytics (p258)
 *   comments:read   also list_auto_replies; comments:write save_auto_reply,
 *                   delete_auto_reply, set_auto_replies (p258)
 *
 * Teams (p173): list_teams shows the teams this connection may work on. When
 * there is more than one, every tool also takes an optional team_id; tools
 * then run as the key's creator in that team, with their role there.
 */

const SCOPE_ORDER = ['posts:read', 'posts:write', 'posts:schedule', 'posts:delete', 'channels:read', 'media:read', 'analytics:read', 'comments:read', 'comments:write', 'messages:read', 'messages:write', 'bank:read', 'bank:write'] as const;
type Scope = (typeof SCOPE_ORDER)[number];

/** Implied scopes: schedule ⇒ write ⇒ read (a scheduler must read). */
const IMPLIES: Partial<Record<Scope, Scope[]>> = {
  'posts:schedule': ['posts:write', 'posts:read'],
  'posts:write': ['posts:read'],
  'comments:write': ['comments:read'],
  'messages:write': ['messages:read'],
  'bank:write': ['bank:read'],
};

export function hasScope(granted: string[], needed: Scope): boolean {
  if (granted.includes(needed)) return true;
  return Object.entries(IMPLIES).some(([s, implied]) => granted.includes(s) && implied.includes(needed));
}

/**
 * What each tool does, for clients and directory reviewers (Claude, ChatGPT):
 * a human title plus the MCP hints, all set explicitly on every tool.
 *   readOnly     changes nothing in Sosial or on any network
 *   destructive  overwrites or removes something the user made
 *   idempotent   repeating the same call has no further effect
 *   openWorld    reaches social networks or reads content from the public
 * Typed against McpTools so a new tool cannot ship without its entry.
 */
type Hints = { title: string; readOnly: boolean; destructive: boolean; idempotent: boolean; openWorld: boolean };
const RO = (title: string, openWorld = false): Hints => ({ title, readOnly: true, destructive: false, idempotent: true, openWorld });
export const TOOL_HINTS: Record<keyof McpTools | 'list_teams', Hints> = {
  list_teams: RO('List teams'),
  create_post: { title: 'Create post', readOnly: false, destructive: false, idempotent: false, openWorld: true },
  update_post: { title: 'Edit post', readOnly: false, destructive: true, idempotent: true, openWorld: true },
  schedule_post: { title: 'Schedule post', readOnly: false, destructive: false, idempotent: true, openWorld: true },
  unschedule_post: { title: 'Unschedule post', readOnly: false, destructive: false, idempotent: true, openWorld: false },
  delete_post: { title: 'Delete post', readOnly: false, destructive: true, idempotent: true, openWorld: false },
  get_post: RO('Get post'),
  get_scheduled_posts: RO('List scheduled posts'),
  get_channels: RO('List channels'),
  get_channel_status: RO('Check channel status'),
  get_media: RO('Browse media'),
  upload_media: { title: 'Upload media', readOnly: false, destructive: false, idempotent: false, openWorld: false },
  list_comments: RO('List comments', true),
  reply_to_comment: { title: 'Reply to comment', readOnly: false, destructive: false, idempotent: false, openWorld: true },
  hide_comment: { title: 'Hide or unhide comment', readOnly: false, destructive: false, idempotent: true, openWorld: true },
  list_conversations: RO('List DM conversations', true),
  list_messages: RO('Read DM conversation', true),
  reply_to_message: { title: 'Reply to DM', readOnly: false, destructive: false, idempotent: false, openWorld: true },
  dm_commenter: { title: 'DM a commenter', readOnly: false, destructive: false, idempotent: false, openWorld: true },
  start_conversation: { title: 'Start a DM', readOnly: false, destructive: false, idempotent: false, openWorld: true },
  get_message_request: RO('Check a started DM'),
  list_mentions: RO('List mentions', true),
  list_channel_posts: RO('List latest channel posts', true),
  delete_channel_post: { title: 'Delete post on the network', readOnly: false, destructive: true, idempotent: true, openWorld: true },
  list_content_banks: RO('List content banks'),
  search_content_bank: RO('Search content bank'),
  read_content_bank: RO('Read content bank'),
  add_to_content_bank: { title: 'Add to content bank', readOnly: false, destructive: false, idempotent: false, openWorld: false },
  get_analytics: RO('Get analytics'),
  list_ideas: RO('List ideas'),
  save_idea: { title: 'Save idea', readOnly: false, destructive: false, idempotent: false, openWorld: false },
  delete_idea: { title: 'Delete idea', readOnly: false, destructive: true, idempotent: true, openWorld: false },
  list_templates: RO('List templates'),
  save_template: { title: 'Save template', readOnly: false, destructive: false, idempotent: false, openWorld: false },
  delete_template: { title: 'Delete template', readOnly: false, destructive: true, idempotent: true, openWorld: false },
  list_brand_voices: RO('List brand voices'),
  save_brand_voice: { title: 'Save brand voice', readOnly: false, destructive: false, idempotent: false, openWorld: false },
  list_link_pages: RO('List link pages'),
  update_link_page: { title: 'Edit link page', readOnly: false, destructive: false, idempotent: true, openWorld: false },
  save_link_block: { title: 'Save link page block', readOnly: false, destructive: false, idempotent: false, openWorld: false },
  delete_link_block: { title: 'Remove link page block', readOnly: false, destructive: true, idempotent: true, openWorld: false },
  reorder_link_blocks: { title: 'Reorder link page blocks', readOnly: false, destructive: false, idempotent: true, openWorld: false },
  publish_link_page: { title: 'Publish link page', readOnly: false, destructive: false, idempotent: false, openWorld: true },
  list_auto_replies: RO('List auto-replies'),
  save_auto_reply: { title: 'Save auto-reply', readOnly: false, destructive: false, idempotent: false, openWorld: true },
  delete_auto_reply: { title: 'Delete auto-reply', readOnly: false, destructive: true, idempotent: true, openWorld: false },
  set_auto_replies: { title: 'Auto-reply switches', readOnly: false, destructive: false, idempotent: true, openWorld: true },
};

function toolMeta(name: keyof typeof TOOL_HINTS) {
  const h = TOOL_HINTS[name];
  return {
    title: h.title,
    annotations: {
      title: h.title,
      readOnlyHint: h.readOnly,
      destructiveHint: h.destructive,
      idempotentHint: h.idempotent,
      openWorldHint: h.openWorld,
    },
  };
}

export function buildMcpServer(ctx: {
  sb: Parameters<typeof createMcpTools>[0]['sb'];
  admin: Parameters<typeof createMcpTools>[0]['admin'];
  workspaceId: string;
  userId: string;
  keyId: string;
  role: string;
  scopes: string[];
  /** Teams this connection may reach (default team first). */
  teams?: TeamRef[];
  /** p257: what this connection may do on its own (default auto). */
  postingMode?: PostingMode;
  /** Public origin for approval links (e.g. https://example.com). */
  origin?: string;
  /** PAYG keys keep no post/comment/DM content after the work completes. */
  billingMode?: 'plan' | 'payg';
}): { server: McpServer; tools: McpTools } {
  const tools = createMcpTools(ctx);
  const server = new McpServer({ name: 'sosial', version: '1.0.0' });
  const userIdent = ctx.userId;
  const teams = ctx.teams?.length ? ctx.teams : [{ id: ctx.workspaceId, name: 'This team', role: ctx.role, home: true }];
  const multi = teams.length > 1;
  const mode = ctx.postingMode ?? 'auto';
  // Tells the agent up front what this connection is set to (Sosial, Team,
  // API keys), so it plans for it instead of being surprised by a refusal.
  const modeNote = mode === 'auto' ? '' : ` Posting mode for this connection: ${POSTING_MODE_INFO[mode].label}. ${POSTING_MODE_INFO[mode].body}`;

  // Tools bound to another team, built on first use within this request.
  const perTeam = new Map<string, McpTools>([[ctx.workspaceId, tools]]);
  const toolsFor = (teamId: string): McpTools | null => {
    const known = perTeam.get(teamId);
    if (known) return known;
    const t = teams.find((x) => x.id === teamId);
    if (!t) return null;
    const built = createMcpTools({ ...ctx, workspaceId: t.id, role: t.role });
    perTeam.set(teamId, built);
    return built;
  };
  const teamIdArg = z
    .string()
    .uuid()
    .optional()
    .describe('Which team to act on (an id from list_teams). Default: ' + (teams[0]?.name ?? 'the home team') + '.');

  server.registerTool(
    'list_teams',
    {
      ...toolMeta('list_teams'),
      description:
        'List the Sosial teams (workspaces) this connection may work on, with your role in each. ' +
        (multi ? 'Pass a team id as team_id on any other tool to act on that team.' : 'This connection works on one team only.'),
      inputSchema: {},
    },
    async () => ({
      content: [{
        type: 'text' as const,
        text: JSON.stringify(ok({
          teams: teams.map((t) => ({ id: t.id, name: t.name, role: t.role, default: t.id === ctx.workspaceId })),
        })),
      }],
    }),
  );

  const register = (
    name: keyof McpTools,
    def: {
      scope: Scope;
      shape: Record<string, z.ZodTypeAny> | z.ZodObject<z.ZodRawShape>;
      summaryText: string;
      run: (args: never) => Promise<Record<string, unknown>>;
    },
  ) => {
    const rawShape =
      def.shape instanceof z.ZodObject
        ? (def.shape.shape as Record<string, z.ZodTypeAny>)
        : (def.shape as Record<string, z.ZodTypeAny>);
    // A tool this connection can never call is not listed (a key made with
    // fewer permissions), so clients and reviewers only see what works.
    if (!hasScope(ctx.scopes, def.scope)) return;
    server.registerTool(
      name,
      {
        ...toolMeta(name),
        description: `[${def.scope}] ${def.summaryText}${toolMeta(name).annotations?.readOnlyHint ? '' : modeNote}`,
        inputSchema: multi ? { ...rawShape, team_id: teamIdArg } : rawShape,
      },
      async (rawArgs) => {
        const { team_id: teamId, ...args } = rawArgs as Record<string, unknown> & { team_id?: string };
        const teamTools = teamId ? toolsFor(teamId) : tools;
        if (!teamTools) {
          return {
            content: [{
              type: 'text' as const,
              text: JSON.stringify(fail('forbidden', 'This connection cannot work on that team. Call list_teams for the teams it can use.')),
            }],
          };
        }
        const run = (teamTools[name] as { run: (a: never) => Promise<Record<string, unknown>> }).run;
        if (!hasScope(ctx.scopes, def.scope)) {
          return {
            content: [{
              type: 'text' as const,
              text: JSON.stringify(fail('insufficient_scope', `This action requires permission: ${def.scope}. Reconnect your AI client with that scope enabled.`)),
            }],
          };
        }
        const res = await withLogging(ctx.admin, ctx.keyId, teamId ?? ctx.workspaceId, userIdent, name, () =>
          run(args as never),
        )();
        return { content: [{ type: 'text' as const, text: JSON.stringify(res) }] };
      },
    );
  };

  for (const [name, def] of Object.entries(tools)) {
    register(name as keyof McpTools, def as never);
  }

  return { server, tools };
}

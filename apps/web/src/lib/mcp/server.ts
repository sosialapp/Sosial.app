import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { createMcpTools, type McpTools } from './tools';
import { ok, fail, withLogging } from './respond';
import type { TeamRef } from '@/lib/teamAccess';

/**
 * MCP server assembly: registers each tool with its scope requirement and
 * plainly-worded side-effect description (the anti-footgun contract), then
 * wraps every run with logging + the stable response envelope.
 *
 * Scope model (least privilege, server-enforced):
 *   posts:read      get_post, get_scheduled_posts, resources
 *   posts:write     create_post (drafts), update_post
 *   posts:schedule  schedule_post, unschedule_post
 *   posts:delete    delete_post (off by default, do not grant to clients)
 *   channels:read   get_channels, get_channel_status
 *   media:read      get_media
 *   comments:read   list_comments
 *   comments:write  reply_to_comment
 *   bank:read       list_content_banks, search_content_bank, read_content_bank
 *   bank:write      add_to_content_bank (notes only; the plan's item cap applies)
 *   analytics:read  (unregistered: post_stats has no clean service yet)
 *
 * Teams (p173): list_teams shows the teams this connection may work on. When
 * there is more than one, every tool also takes an optional team_id; tools
 * then run as the key's creator in that team, with their role there.
 */

const SCOPE_ORDER = ['posts:read', 'posts:write', 'posts:schedule', 'posts:delete', 'channels:read', 'media:read', 'comments:read', 'comments:write', 'bank:read', 'bank:write'] as const;
type Scope = (typeof SCOPE_ORDER)[number];

/** Implied scopes: schedule ⇒ write ⇒ read (a scheduler must read). */
function hasScope(granted: string[], needed: Scope): boolean {
  if (!granted.includes(needed)) return false;
  const implies: Partial<Record<Scope, Scope[]>> = {
    'posts:schedule': ['posts:write'],
    'posts:write': ['posts:read'],
    'comments:write': ['comments:read'],
  };
  for (const [s, implied] of Object.entries(implies)) {
    if (implied.includes(needed) && granted.includes(s)) return true;
  }
  return true;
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
}): { server: McpServer; tools: McpTools } {
  const tools = createMcpTools(ctx);
  const server = new McpServer({ name: 'sosial', version: '1.0.0' });
  const userIdent = ctx.userId;
  const teams = ctx.teams?.length ? ctx.teams : [{ id: ctx.workspaceId, name: 'This team', role: ctx.role, home: true }];
  const multi = teams.length > 1;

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
    server.registerTool(
      name,
      {
        description: `[${def.scope}] ${def.summaryText}`,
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

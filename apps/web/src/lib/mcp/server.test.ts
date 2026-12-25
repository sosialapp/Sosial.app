import { describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

// The tools module pulls in server-only modules; none of them run here.
vi.mock('server-only', () => ({}));

const ALL = ['posts:read', 'posts:write', 'posts:schedule', 'posts:delete', 'channels:read', 'media:read', 'comments:read', 'comments:write', 'messages:read', 'messages:write', 'bank:read', 'bank:write'];

async function listTools(scopes: string[]) {
  const { buildMcpServer } = await import('./server');
  const fake = {} as never;
  const { server } = buildMcpServer({ sb: fake, admin: fake, workspaceId: 'w', userId: 'u', keyId: 'k', role: 'owner', scopes });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '1.0.0' });
  await Promise.all([server.connect(a), client.connect(b)]);
  const { tools } = await client.listTools();
  await client.close();
  return tools;
}

/** Every oneOf/anyOf/allOf branch must contain a real schema. Directory
 *  reviewers flagged an empty union; this catches a regression. */
function emptyUnionPaths(node: unknown, path = '$'): string[] {
  if (!node || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap((c, i) => emptyUnionPaths(c, `${path}[${i}]`));
  const out: string[] = [];
  for (const [k, v] of Object.entries(node)) {
    if ((k === 'oneOf' || k === 'anyOf' || k === 'allOf') && Array.isArray(v) && v.length === 0) {
      out.push(`${path}.${k}`);
    }
    out.push(...emptyUnionPaths(v, `${path}.${k}`));
  }
  return out;
}

describe('MCP server tool listing', () => {
  it('gives every tool a title and all three directory hints', async () => {
    const tools = await listTools(ALL);
    expect(tools).toHaveLength(46);
    for (const t of tools) {
      expect(t.title, t.name).toBeTruthy();
      expect(typeof t.annotations?.readOnlyHint, t.name).toBe('boolean');
      expect(typeof t.annotations?.destructiveHint, t.name).toBe('boolean');
      expect(typeof t.annotations?.openWorldHint, t.name).toBe('boolean');
    }
    const by = Object.fromEntries(tools.map((t) => [t.name, t.annotations]));
    expect(by.get_post?.readOnlyHint).toBe(true);
    expect(by.delete_post?.destructiveHint).toBe(true);
    expect(by.reply_to_comment?.openWorldHint).toBe(true);
    expect(by.hide_comment?.openWorldHint).toBe(true);
    expect(by.list_messages?.readOnlyHint).toBe(true);
    expect(by.reply_to_message?.openWorldHint).toBe(true);
    expect(by.delete_channel_post?.destructiveHint).toBe(true);
  });

  it('gives an OAuth connection (Claude, ChatGPT) every tool', async () => {
    const { OAUTH_SCOPES } = await import('@/lib/mcpOauth');
    expect(await listTools(OAUTH_SCOPES)).toHaveLength(47);
  });

  it('lists only the tools a narrower key can call', async () => {
    const names = (await listTools(['posts:schedule', 'channels:read', 'bank:read'])).map((t) => t.name);
    for (const hidden of ['delete_post', 'delete_channel_post', 'list_comments', 'reply_to_comment', 'hide_comment', 'list_conversations', 'reply_to_message', 'add_to_content_bank', 'get_media']) {
      expect(names).not.toContain(hidden);
    }
    for (const shown of ['create_post', 'schedule_post', 'get_post', 'search_content_bank', 'read_content_bank', 'list_teams']) {
      expect(names).toContain(shown);
    }
  });

  it('has no Studio design tools (removed 2026-12-14)', async () => {
    const names = (await listTools(ALL)).map((t) => t.name);
    for (const gone of ['list_design_templates', 'create_design', 'post_design', 'render_design']) {
      expect(names).not.toContain(gone);
    }
  });

  it('applies implied scopes', async () => {
    const { hasScope } = await import('./server');
    expect(hasScope(['posts:schedule'], 'posts:read')).toBe(true);
    expect(hasScope(['posts:schedule'], 'posts:write')).toBe(true);
    expect(hasScope(['comments:write'], 'comments:read')).toBe(true);
    expect(hasScope(['messages:write'], 'messages:read')).toBe(true);
    expect(hasScope(['messages:read'], 'messages:write')).toBe(false);
    expect(hasScope(['posts:read'], 'posts:write')).toBe(false);
    expect(hasScope([], 'posts:read')).toBe(false);
  });

  it('publishes usable JSON schemas (no empty union branches)', async () => {
    const { OAUTH_SCOPES } = await import('@/lib/mcpOauth');
    const tools = await listTools(OAUTH_SCOPES);

    // No tool ships an empty oneOf/anyOf/allOf anywhere in its schema.
    for (const t of tools) expect(emptyUnionPaths(t.inputSchema), t.name).toEqual([]);
  });
});

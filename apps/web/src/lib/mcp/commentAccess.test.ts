import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

/** p341: MCP and /api/v1/tools keep a limited teammate's key to their channels. */
function setup(limit: string[] | null) {
  const calls: { rpc: string[]; ins: unknown[][] } = { rpc: [], ins: [] };
  const rows: Record<string, unknown> = {
    comments: { id: 'm1', channel_id: 'ch1', platform: 'facebook', author_name: 'Ana', body: 'private words', is_own: false, status: 'new' },
    connected_channels: { id: 'ch1', provider: 'facebook', status: 'connected' },
  };
  const from = (table: string) => {
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'neq', 'gt', 'gte', 'lt', 'is', 'not', 'or', 'order', 'limit', 'range', 'insert', 'update', 'delete', 'upsert']) q[m] = () => q;
    q.in = (...a: unknown[]) => { calls.ins.push([table, ...a]); return q; };
    q.maybeSingle = async () => ({ data: rows[table] ?? null, error: null });
    q.single = q.maybeSingle;
    q.then = (res: (v: unknown) => unknown) => res({ data: [], error: null, count: 0 });
    return q;
  };
  const rpc = async (name: string) => {
    calls.rpc.push(name);
    return { data: name === 'member_channel_limit' ? limit : null, error: null };
  };
  return { admin: { from, rpc } as never, calls };
}

async function tools(admin: never) {
  const { createMcpTools } = await import('./tools');
  return createMcpTools({
    sb: admin, admin, workspaceId: 'w', userId: 'u', keyId: 'k', role: 'member', postingMode: 'auto', origin: 'https://example.test',
  } as never) as unknown as Record<string, { run: (a: unknown) => Promise<unknown> }>;
}

describe('comments for a key made by a limited teammate', () => {
  // The first import of the tools is slow on a busy machine.
  beforeAll(async () => { await import('./tools'); }, 60_000);

  it.each(['reply_to_comment', 'hide_comment'])('%s refuses another channel without quoting the comment', async (name) => {
    const { admin, calls } = setup(['other']);
    const r = JSON.stringify(await (await tools(admin))[name].run({ comment_id: 'm1', text: 'hi', confirm: true }));
    expect(r).toContain('forbidden');
    expect(r).not.toContain('private words');
    expect(calls.rpc.filter((x) => x.startsWith('enqueue_'))).toEqual([]);
  });

  it.each(['list_comments', 'list_mentions'])('%s asks only for their channels', async (name) => {
    const a = setup(['ch1']);
    await (await tools(a.admin))[name].run({});
    expect(a.calls.ins).toContainEqual(['comments', 'channel_id', ['ch1']]);
    const b = setup(null);
    await (await tools(b.admin))[name].run({});
    expect(b.calls.ins.filter((x) => x[0] === 'comments')).toEqual([]);
  });
});

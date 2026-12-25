import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { postLocked } from './postAccess';

/** p342: a limited teammate's key posts only on their channels. */
function setup(limit: string[] | null, targets: (string | null)[] | 'error' = ['ch1']) {
  const calls: string[] = [];
  const channels = ['ch1', 'ch2'].map((id) => ({ id: uuid(id), provider: 'facebook', status: 'connected', display_name: id }));
  const from = (table: string) => {
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'neq', 'in', 'is', 'not', 'or', 'order', 'limit', 'range']) q[m] = () => q;
    for (const m of ['insert', 'update', 'delete', 'upsert']) q[m] = () => { calls.push(`${m} ${table}`); return q; };
    q.maybeSingle = async () => ({ data: null, error: null });
    q.single = q.maybeSingle;
    q.then = (res: (v: unknown) => unknown) => {
      if (table === 'connected_channels') return res({ data: channels, error: null });
      if (table === 'post_targets') {
        return res(targets === 'error' ? { data: null, error: { message: 'x' } } : { data: targets.map((c) => ({ channel_id: c && uuid(c) })), error: null });
      }
      return res({ data: [], error: null });
    };
    return q;
  };
  const rpc = async (name: string) => ({ data: name === 'member_channel_limit' ? limit && limit.map(uuid) : null, error: null });
  return { admin: { from, rpc } as never, calls };
}
const uuid = (c: string) => `00000000-0000-4000-8000-00000000000${c.slice(-1)}`;

describe('postLocked', () => {
  const run = (limit: string[] | null, targets?: (string | null)[] | 'error', user: string | null = 'u') =>
    postLocked(setup(limit, targets).admin, 'w', user, 'p');

  it('leaves owners, admins, full teammates and keys without a maker alone', async () => {
    expect(await run(null, ['ch1', 'ch2'])).toBeNull();
    expect(await run([], ['ch1'], null)).toBeNull();
  });
  it('passes when every channel is theirs, or the post is gone', async () => {
    expect(await run(['ch1'], ['ch1', null])).toBeNull();
    expect(await run(['ch1'], [])).toBeNull();
  });
  it('refuses when one channel is not theirs, or when it cannot tell', async () => {
    expect(await run(['ch1'], ['ch1', 'ch2'])).toMatchObject({ ok: false, code: 'forbidden' });
    expect(await run(['ch1'], 'error')).toMatchObject({ code: 'forbidden' });
  });
});

describe('MCP posting tools for a limited teammate', () => {
  beforeAll(async () => { await import('./mcp/tools'); }, 60_000);
  const call = async (s: ReturnType<typeof setup>, name: string, args: unknown) => {
    const { createMcpTools } = await import('./mcp/tools');
    const t = createMcpTools({
      sb: s.admin, admin: s.admin, workspaceId: 'w', userId: 'u', keyId: 'k', role: 'member', postingMode: 'auto', origin: 'https://example.test',
    } as never) as unknown as Record<string, { run: (a: unknown) => Promise<unknown> }>;
    return JSON.stringify(await t[name].run(args));
  };
  const wrote = (s: ReturnType<typeof setup>) => s.calls.filter((c) => / (posts|post_targets)$/.test(c));

  it('create_post refuses if any channel is not theirs, before asking to confirm', async () => {
    const s = setup(['ch1']);
    expect(await call(s, 'create_post', { content: 'hi', channel_ids: [uuid('ch1'), uuid('ch2')], publish_now: true })).toContain('"forbidden"');
    expect(wrote(s)).toEqual([]);
  });
  it.each(['update_post', 'schedule_post', 'unschedule_post', 'delete_post'])('%s refuses a post on another channel', async (name) => {
    const s = setup(['ch1'], ['ch2']);
    expect(await call(s, name, { post_id: 'p', scheduled_at: '2099-01-01T00:00:00Z', content: 'x', confirm: 'yes' })).toContain('"forbidden"');
    expect(wrote(s)).toEqual([]);
  });
  it('get_channels says which ones can be posted to', async () => {
    const r = JSON.parse(await call(setup(['ch1']), 'get_channels', {}));
    const list = (r.channels ?? JSON.parse(r.content?.[0]?.text ?? '{}').channels) as { can_post: boolean; inbox_only: boolean }[];
    expect(list.map((c) => c.can_post)).toEqual([true, false]);
    expect(list.map((c) => c.inbox_only)).toEqual([false, false]);
  });
});

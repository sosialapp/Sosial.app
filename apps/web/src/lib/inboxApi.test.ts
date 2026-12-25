import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

/** A tiny stand-in for the Supabase query builder: every filter chains,
 *  and maybeSingle / awaiting return the row queued for that table. */
function fakeAdmin(rows: Record<string, unknown>, calls: { rpc?: unknown[]; inserts?: unknown[] } = {}) {
  const chain = (table: string) => {
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'neq', 'gt', 'in', 'is', 'order', 'limit', 'range']) q[m] = () => q;
    q.maybeSingle = async () => ({ data: rows[table] ?? null, error: null });
    q.insert = async (v: unknown) => { (calls.inserts ??= []).push(v); return { error: null }; };
    q.update = () => q;
    q.then = (res: (v: unknown) => unknown) => res({ data: rows[table] ?? [], error: null });
    return q;
  };
  return {
    from: chain,
    rpc: async (...a: unknown[]) => {
      if (a[0] === 'workspace_plan') return { data: rows.plan ?? 'pro', error: null };
      (calls.rpc ??= []).push(a);
      return { error: null };
    },
  } as never;
}

const conv = (platform: string) => ({ id: 'c1', channel_id: 'ch1', platform, participant_name: 'Ana' });
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

describe('checkMessageReply', () => {
  it('lets Instagram reply inside the 24 hour window', async () => {
    const { checkMessageReply } = await import('./inboxApi');
    const r = await checkMessageReply(fakeAdmin({
      conversations: conv('instagram'),
      messages: { sent_at: hoursAgo(2) },
      connected_channels: { id: 'ch1', status: 'connected' },
    }), 'w', 'c1', null);
    expect(r.ok).toBe(true);
  });

  it('refuses Facebook after 24 hours with a plain reason', async () => {
    const { checkMessageReply } = await import('./inboxApi');
    const r = await checkMessageReply(fakeAdmin({
      conversations: conv('facebook'),
      messages: { sent_at: hoursAgo(30) },
      connected_channels: { id: 'ch1', status: 'connected' },
    }), 'w', 'c1', null);
    expect(r).toMatchObject({ ok: false, code: 'validation_failed' });
    expect(!r.ok && r.message).toMatch(/24 hours/);
  });

  it('has no window on Bluesky', async () => {
    const { checkMessageReply } = await import('./inboxApi');
    const r = await checkMessageReply(fakeAdmin({
      conversations: conv('bluesky'),
      connected_channels: { id: 'ch1', status: 'connected' },
    }), 'w', 'c1', null);
    expect(r.ok).toBe(true);
  });

  it('refuses a disconnected channel and an unknown conversation', async () => {
    const { checkMessageReply } = await import('./inboxApi');
    const off = await checkMessageReply(fakeAdmin({
      conversations: conv('mastodon'),
      connected_channels: { id: 'ch1', status: 'expired' },
    }), 'w', 'c1', null);
    expect(off).toMatchObject({ ok: false, code: 'channel_not_connected' });
    const none = await checkMessageReply(fakeAdmin({}), 'w', 'c1', null);
    expect(none).toMatchObject({ ok: false, code: 'not_found' });
  });

  it('refuses a free plan', async () => {
    const { checkMessageReply } = await import('./inboxApi');
    const r = await checkMessageReply(fakeAdmin({
      conversations: conv('bluesky'),
      connected_channels: { id: 'ch1', status: 'connected' },
      plan: 'free',
    }), 'w', 'c1', null);
    expect(r).toMatchObject({ ok: false, code: 'forbidden' });
  });

  it('refuses a network with no DM API', async () => {
    const { checkMessageReply } = await import('./inboxApi');
    const r = await checkMessageReply(fakeAdmin({ conversations: conv('youtube') }), 'w', 'c1', null);
    expect(r).toMatchObject({ ok: false, code: 'validation_failed' });
  });
});

describe('queueMessageReply', () => {
  it('queues trimmed text through enqueue_send_message', async () => {
    const { queueMessageReply } = await import('./inboxApi');
    const calls: { rpc?: unknown[] } = {};
    const r = await queueMessageReply(fakeAdmin({}, calls), conv('bluesky'), '  hi there  ');
    expect(r.ok).toBe(true);
    expect(calls.rpc?.[0]).toEqual(['enqueue_send_message', { p_channel: 'ch1', p_conversation: 'c1', p_text: 'hi there' }]);
  });

  it('refuses empty and over-long text', async () => {
    const { queueMessageReply } = await import('./inboxApi');
    expect((await queueMessageReply(fakeAdmin({}), conv('bluesky'), '   ')).ok).toBe(false);
    expect((await queueMessageReply(fakeAdmin({}), conv('bluesky'), 'x'.repeat(2001))).ok).toBe(false);
  });
});

describe('channel post delete', () => {
  const post = (provider: string, deleted_at: string | null = null) => ({ id: 'p1', provider, body: 'hello', url: null, deleted_at });

  it('refuses TikTok, members, and unknown posts', async () => {
    const { checkChannelPostDelete } = await import('./inboxApi');
    expect(await checkChannelPostDelete(fakeAdmin({ channel_posts: post('tiktok') }), 'w', 'p1', 'owner'))
      .toMatchObject({ ok: false, code: 'validation_failed' });
    expect(await checkChannelPostDelete(fakeAdmin({ channel_posts: post('threads') }), 'w', 'p1', 'member'))
      .toMatchObject({ ok: false, code: 'forbidden' });
    expect(await checkChannelPostDelete(fakeAdmin({}), 'w', 'p1', 'owner'))
      .toMatchObject({ ok: false, code: 'not_found' });
  });

  it('refuses an Instagram account connected with an Instagram login, and says to use the app', async () => {
    const { checkChannelPostDelete } = await import('./inboxApi');
    const r = await checkChannelPostDelete(
      fakeAdmin({ channel_posts: { ...post('instagram'), channel_id: 'ch1' }, connected_channels: { metadata: { deleteInApp: true } } }),
      'w', 'p1', 'owner',
    );
    expect(r).toMatchObject({ ok: false, code: 'validation_failed' });
    expect(r.ok ? '' : r.message).toMatch(/Instagram app/);
    const fb = await checkChannelPostDelete(
      fakeAdmin({ channel_posts: { ...post('instagram'), channel_id: 'ch1' }, connected_channels: { metadata: {} } }),
      'w', 'p1', 'owner',
    );
    expect(fb.ok).toBe(true);
  });

  it('queues a delete job for an owner, and not twice for a deleted post', async () => {
    const { checkChannelPostDelete, queueChannelPostDelete } = await import('./inboxApi');
    const ok = await checkChannelPostDelete(fakeAdmin({ channel_posts: post('bluesky') }), 'w', 'p1', 'admin');
    expect(ok.ok).toBe(true);
    const calls: { inserts?: unknown[] } = {};
    const q = await queueChannelPostDelete(fakeAdmin({}, calls), post('bluesky'));
    expect(q).toMatchObject({ ok: true, data: { queued: true } });
    expect(calls.inserts?.[0]).toMatchObject({ kind: 'delete_channel_post', payload: { channel_post_id: 'p1' } });
    const again = await queueChannelPostDelete(fakeAdmin({}, calls), post('bluesky', hoursAgo(1)));
    expect(again).toMatchObject({ ok: true, data: { queued: false, already_deleted: true } });
    expect(calls.inserts).toHaveLength(1);
  });
});

describe('a teammate with only some channels (p339)', () => {
  const base = { conversations: conv('bluesky'), connected_channels: { id: 'ch1', provider: 'bluesky', status: 'connected' }, comments: { id: 'm1', channel_id: 'ch1', platform: 'bluesky', body: 'hi' }, direct_message_requests: { id: 'r1', channel_id: 'ch1' } };

  it('can use the chats of their channel', async () => {
    const api = await import('./inboxApi');
    expect((await api.listMessages(fakeAdmin(base), 'w', 'c1', 30, ['ch1'])).ok).toBe(true);
    expect((await api.checkMessageReply(fakeAdmin(base), 'w', 'c1', ['ch1'])).ok).toBe(true);
    expect((await api.findComment(fakeAdmin(base), 'w', 'm1', ['ch1'])).ok).toBe(true);
    expect((await api.findDmChannel(fakeAdmin(base), 'w', 'ch1', ['ch1'])).ok).toBe(true);
    expect((await api.getDmRequest(fakeAdmin(base), 'w', 'r1', ['ch1'])).ok).toBe(true);
  });

  it.each([[['other']], [[]]])('cannot read, answer or start chats elsewhere: %j', async (only) => {
    const api = await import('./inboxApi');
    expect(await api.listMessages(fakeAdmin(base), 'w', 'c1', 30, only)).toMatchObject({ ok: false, code: 'not_found' });
    expect(await api.checkMessageReply(fakeAdmin(base), 'w', 'c1', only)).toMatchObject({ ok: false, code: 'not_found' });
    expect(await api.findComment(fakeAdmin(base), 'w', 'm1', only)).toMatchObject({ ok: false, code: 'forbidden' });
    expect(await api.findDmChannel(fakeAdmin(base), 'w', 'ch1', only)).toMatchObject({ ok: false, code: 'forbidden' });
    expect(await api.getDmRequest(fakeAdmin(base), 'w', 'r1', only)).toMatchObject({ ok: false, code: 'not_found' });
  });

  it('shows nothing when the check itself fails, and has no limit when the database says so', async () => {
    const { channelLimit, channelAllowed } = await import('./chatAccess');
    const db = (r: unknown) => ({ rpc: async () => r }) as never;
    expect(await channelLimit(db({ data: null, error: { message: 'down' } }), 'w', 'u')).toEqual([]);
    expect(await channelLimit(db({ data: null, error: null }), 'w', 'u')).toBeNull();
    expect(await channelLimit(db({ data: ['ch1'], error: null }), 'w', 'u')).toEqual(['ch1']);
    expect(channelAllowed([], 'ch1')).toBe(false);
    expect(channelAllowed(null, 'ch1')).toBe(true);
  });
});

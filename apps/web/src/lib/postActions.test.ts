import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

vi.mock('@/lib/posts', () => ({
  assertTikTokTargetsReady: vi.fn(async () => {}),
  reschedulePost: vi.fn(async () => {}),
  deletePost: vi.fn(async () => {}),
  friendlyLimit: (m: string) => m,
  openApproval: vi.fn(async () => {}),
}));
const team = vi.hoisted(() => ({ member: false, fail: false }));
vi.mock('@/lib/postApproval', () => ({
  needsApproval: async (_a: unknown, _w: string, u?: string | null) => {
    if (team.fail) throw new Error('down');
    return !!u && team.member;
  },
}));

import { deletePostAction, schedulePostAction, unschedulePostAction, updatePostAction } from './postActions';
import { deletePost, openApproval, reschedulePost } from '@/lib/posts';

/** Minimal query-builder fake: one post row (or none), records updates. */
function fakeAdmin(post: { id: string; status: string; scheduled_at: string | null; timezone: string | null } | null) {
  const updates: { table: string; patch: Record<string, unknown> }[] = [];
  const admin = {
    from(table: string) {
      const q = {
        select: () => q,
        eq: () => q,
        in: () => q,
        maybeSingle: async () => ({ data: post, error: null }),
        update(patch: Record<string, unknown>) {
          updates.push({ table, patch });
          const u = { eq: () => u, in: () => u, then: (r: (v: { error: null }) => void) => r({ error: null }) };
          return u;
        },
      };
      return q;
    },
  } as unknown as SupabaseClient;
  return { admin, updates };
}

const future = () => new Date(Date.now() + 60 * 60_000).toISOString();
const draft = { id: 'p1', status: 'draft', scheduled_at: null, timezone: null };

describe('postActions', () => {
  it('reports a post outside the workspace as not found', async () => {
    const { admin } = fakeAdmin(null);
    const r = await updatePostAction(admin, 'w1', 'p1', { content: 'x' });
    expect(r).toMatchObject({ ok: false, code: 'not_found' });
  });

  it('refuses to edit a sent post', async () => {
    const { admin, updates } = fakeAdmin({ ...draft, status: 'sent' });
    const r = await updatePostAction(admin, 'w1', 'p1', { content: 'x' });
    expect(r).toMatchObject({ ok: false, code: 'validation_failed' });
    expect(updates).toHaveLength(0);
  });

  it('rejects a near time before writing the text', async () => {
    const { admin, updates } = fakeAdmin(draft);
    const r = await updatePostAction(admin, 'w1', 'p1', {
      content: 'new', scheduled_at: new Date(Date.now() + 60_000).toISOString(),
    });
    expect(r).toMatchObject({ ok: false, code: 'scheduled_in_past' });
    expect(updates).toHaveLength(0);
  });

  it('scheduling a draft queues the post and its targets', async () => {
    const { admin, updates } = fakeAdmin(draft);
    const r = await schedulePostAction(admin, 'w1', 'p1', future(), 'Asia/Kuala_Lumpur');
    expect(r.ok).toBe(true);
    expect(reschedulePost).toHaveBeenCalled();
    expect(updates.map((u) => u.patch.status)).toEqual(['queued', 'queued']);
  });

  it('will not unschedule a post that is publishing', async () => {
    const { admin } = fakeAdmin({ ...draft, status: 'publishing' });
    expect(await unschedulePostAction(admin, 'w1', 'p1')).toMatchObject({ ok: false });
  });

  it('deletes a queued post but not one mid-publish', async () => {
    expect(await deletePostAction(fakeAdmin({ ...draft, status: 'publishing' }).admin, 'w1', 'p1')).toMatchObject({ ok: false });
    expect(deletePost).not.toHaveBeenCalled();
    expect(await deletePostAction(fakeAdmin({ ...draft, status: 'queued' }).admin, 'w1', 'p1')).toMatchObject({ ok: true });
    expect(deletePost).toHaveBeenCalledTimes(1);
  });
});

describe('cancelling a scheduled post', () => {
  type Row = Record<string, unknown>;
  function world(jobs: Row[]) {
    const tables: Record<string, Row[]> = {
      posts: [{ id: 'p1', workspace_id: 'w1', body: 'Hi', chain_id: null, status: 'queued', scheduled_at: null, timezone: null }],
      post_targets: ['a', 'b'].map((id) => ({ id, post_id: 'p1', status: 'queued', scheduled_at: null, sent_at: null })),
      job_queue: jobs,
    };
    const admin = {
      from(table: string) {
        let rows = tables[table];
        let patch: Row | null = null;
        const run = () => {
          if (patch) rows.forEach((r) => Object.assign(r, patch));
          return rows.map((r) => ({ ...r }));
        };
        const q = {
          select: () => q,
          update: (p: Row) => { patch = p; return q; },
          eq: (k: string, v: unknown) => { rows = rows.filter((r) => r[k] === v); return q; },
          in: (k: string, v: unknown[]) => { rows = rows.filter((r) => v.includes(r[k])); return q; },
          maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
          then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: run(), error: null }).then(ok),
        };
        return q;
      },
    } as unknown as SupabaseClient;
    return { admin, tables };
  }

  it('takes every channel off and makes it a draft', async () => {
    const w = world([{ idempotency_key: 'publish_target:a', status: 'queued' }]);
    expect(await unschedulePostAction(w.admin, 'w1', 'p1')).toEqual({ ok: true, data: { post_id: 'p1', status: 'draft' } });
    expect(w.tables.post_targets.map((t) => t.status)).toEqual(['pending', 'pending']);
  });

  it('refuses to cancel or delete while a channel is being posted', async () => {
    const w = world([{ idempotency_key: 'publish_target:b', status: 'running' }]);
    vi.mocked(deletePost).mockClear();
    expect(await unschedulePostAction(w.admin, 'w1', 'p1')).toMatchObject({ ok: false, code: 'validation_failed' });
    expect(await deletePostAction(w.admin, 'w1', 'p1')).toMatchObject({ ok: false, code: 'validation_failed' });
    expect(deletePost).not.toHaveBeenCalled();
    expect(w.tables.posts[0].status).toBe('queued');
  });
});

/** p343: a teammate's key or AI tool cannot skip approval. */
describe('approval', () => {
  const as = (member: boolean, fail = false) => { team.member = member; team.fail = fail; vi.mocked(openApproval).mockClear(); };

  it('sends a teammate\'s draft to Approvals instead of the queue', async () => {
    as(true);
    const { admin, updates } = fakeAdmin(draft);
    const r = await schedulePostAction(admin, 'w1', 'p1', future(), undefined, 'u1');
    expect(r).toMatchObject({ ok: true, data: { status: 'waiting_for_approval' } });
    expect(updates.map((u) => u.patch.status)).toEqual(['approval', 'needs_approval']);
    expect(openApproval).toHaveBeenCalledTimes(1);
  });
  it('queues for owners, admins and keys with no known maker', async () => {
    for (const [member, user] of [[false, 'u1'], [true, null]] as const) {
      as(member);
      const { admin, updates } = fakeAdmin(draft);
      expect(await schedulePostAction(admin, 'w1', 'p1', future(), undefined, user)).toMatchObject({ data: { status: 'scheduled' } });
      expect(updates.map((u) => u.patch.status)).toEqual(['queued', 'queued']);
    }
  });
  it('takes an approved post off the schedule before a teammate\'s new text is saved', async () => {
    as(true);
    const { admin, updates } = fakeAdmin({ ...draft, status: 'queued' });
    const r = await updatePostAction(admin, 'w1', 'p1', { content: 'new', scheduled_at: future() }, 'u1');
    expect(r).toMatchObject({ ok: true, data: { status: 'waiting_for_approval', scheduled: { status: 'waiting_for_approval' } } });
    expect(updates.map((u) => u.patch.status ?? u.patch.body)).toEqual(['approval', 'needs_approval', 'new']);
  });
  it('lets a teammate move the time of an approved post', async () => {
    as(true);
    const { admin, updates } = fakeAdmin({ ...draft, status: 'queued' });
    expect(await updatePostAction(admin, 'w1', 'p1', { scheduled_at: future() }, 'u1')).toMatchObject({ ok: true, data: { scheduled: { status: 'scheduled' } } });
    expect(updates).toHaveLength(0);
  });
  it('changes nothing when the role cannot be checked', async () => {
    as(true, true);
    const { admin, updates } = fakeAdmin(draft);
    expect(await schedulePostAction(admin, 'w1', 'p1', future(), undefined, 'u1')).toMatchObject({ ok: false });
    expect(updates).toHaveLength(0);
    as(false);
  });
});

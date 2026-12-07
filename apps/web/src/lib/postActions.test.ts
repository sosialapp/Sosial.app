import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

vi.mock('@/lib/posts', () => ({
  assertTikTokTargetsReady: vi.fn(async () => {}),
  reschedulePost: vi.fn(async () => {}),
  deletePost: vi.fn(async () => {}),
  friendlyLimit: (m: string) => m,
}));

import { deletePostAction, schedulePostAction, unschedulePostAction, updatePostAction } from './postActions';
import { deletePost, reschedulePost } from '@/lib/posts';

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

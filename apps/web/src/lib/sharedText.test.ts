import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

vi.mock('@/lib/posts', () => ({
  assertTikTokTargetsReady: vi.fn(async () => {}),
  reschedulePost: vi.fn(async () => {}),
  deletePost: vi.fn(async () => {}),
  friendlyLimit: (m: string) => m,
  openApproval: vi.fn(async () => {}),
}));
vi.mock('@/lib/postApproval', () => ({ needsApproval: async () => false }));

import { updatePostAction } from './postActions';

type Row = Record<string, unknown>;

/** Small in-memory tables: enough of the query builder for an edit. */
function db(tables: Record<string, Row[]>) {
  const fail = { table: '' };
  const admin = {
    from(table: string) {
      let rows = tables[table] ?? [];
      let patch: Row | null = null;
      const run = () => {
        if (patch && fail.table === table) return { data: null, error: { message: 'down' } };
        if (patch) rows.forEach((r) => Object.assign(r, patch));
        return { data: rows.map((r) => ({ ...r })), error: null };
      };
      const q = {
        select: () => q,
        update: (p: Row) => { patch = p; return q; },
        eq: (k: string, v: unknown) => { rows = rows.filter((r) => r[k] === v); return q; },
        in: (k: string, v: unknown[]) => { rows = rows.filter((r) => v.includes(r[k])); return q; },
        maybeSingle: async () => { const r = run(); return { data: r.data?.[0] ?? null, error: r.error }; },
        then: (ok: (v: unknown) => unknown) => Promise.resolve(run()).then(ok),
      };
      return q;
    },
  } as unknown as SupabaseClient;
  return { admin, fail };
}

const target = (id: string, provider: string, caption: string | null, more: Row = {}): Row =>
  ({ id, post_id: 'p1', provider, caption, options: {}, status: 'queued', ...more });
let post: Row;
beforeEach(() => {
  post = { id: 'p1', workspace_id: 'w1', body: 'Hello', chain_id: null, status: 'queued', scheduled_at: null, timezone: null };
});
const edit = (admin: SupabaseClient, content: string) => updatePostAction(admin, 'w1', 'p1', { content });

describe('editing a saved post', () => {
  it('changes what every network that shares the text publishes', async () => {
    const targets = [target('a', 'linkedin', 'Hello'), target('b', 'threads', 'Hello'), target('c', 'bluesky', null)];
    const { admin } = db({ posts: [post], post_targets: targets });
    const r = await edit(admin, 'Hello again');
    expect(r).toEqual({ ok: true, data: { post_id: 'p1', updated: true } });
    expect(post.body).toBe('Hello again');
    expect(targets.map((t) => t.caption)).toEqual(['Hello again', 'Hello again', 'Hello again']);
  });

  it('leaves a network its own text and says which', async () => {
    const targets = [target('a', 'linkedin', 'Hello'), target('b', 'x', 'Short one')];
    const { admin } = db({ posts: [post], post_targets: targets });
    expect(await edit(admin, 'New')).toMatchObject({ ok: true, data: { kept_own_text: ['x'] } });
    expect(targets.map((t) => t.caption)).toEqual(['New', 'Short one']);
  });

  it('ignores spaces around the saved text', async () => {
    post.body = 'Hello\n';
    const targets = [target('a', 'linkedin', 'Hello')];
    await edit(db({ posts: [post], post_targets: targets }).admin, 'New');
    expect(targets[0].caption).toBe('New');
  });

  it('never touches a channel that already went out', async () => {
    const targets = [target('a', 'linkedin', 'Hello', { status: 'sent' }), target('b', 'threads', 'Hello')];
    expect(await edit(db({ posts: [post], post_targets: targets }).admin, 'New')).toMatchObject({ ok: true });
    expect(targets.map((t) => t.caption)).toEqual(['Hello', 'New']);
  });

  it('refuses the text of a thread, but not its title', async () => {
    const targets = [target('a', 'x', 'Hello', { options: { thread: ['Hello', 'Two'] } })];
    const { admin } = db({ posts: [post], post_targets: targets });
    expect(await edit(admin, 'New')).toMatchObject({ ok: false, code: 'validation_failed' });
    expect(post.body).toBe('Hello');
    expect(await updatePostAction(admin, 'w1', 'p1', { title: 'T' })).toMatchObject({ ok: true });
    post.chain_id = 'c1';
    expect(await edit(db({ posts: [post], post_targets: [] }).admin, 'New')).toMatchObject({ ok: false });
  });

  it('keeps the old post when the channels cannot be saved, so a retry works', async () => {
    const targets = [target('a', 'linkedin', 'Hello')];
    const { admin, fail } = db({ posts: [post], post_targets: targets });
    fail.table = 'post_targets';
    expect(await edit(admin, 'New')).toMatchObject({ ok: false });
    expect(post.body).toBe('Hello');
    fail.table = '';
    expect(await edit(admin, 'New')).toMatchObject({ ok: true });
    expect([post.body, targets[0].caption]).toEqual(['New', 'New']);
  });
});

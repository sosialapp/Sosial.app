import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createPost, publishPostNow } from './posts';

/** Minimal Supabase: post saves fine, each target answers from `targets`. */
function fake(targets: (string | null)[], existing = false) {
  const deleted: string[] = [];
  let n = 0;
  const sb = {
    from: (table: string) => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: existing ? { id: 'post1' } : null }) }) }),
      upsert: () => {
        if (table === 'posts') return { select: () => ({ single: async () => ({ data: { id: 'post1' }, error: null }) }) };
        const msg = targets[n++];
        return Promise.resolve({ error: msg ? { message: msg } : null });
      },
      delete: () => ({ eq: async (_c: string, id: string) => { deleted.push(`${table}:${id}`); return { error: null }; } }),
    }),
  } as unknown as SupabaseClient;
  return { sb, deleted };
}
const ch = (id: string) => ({ id, provider: 'threads' }) as never;
const make = (sb: SupabaseClient, clientId?: string) =>
  createPost(sb, { workspaceId: 'w', userId: 'u', role: 'owner', title: '', body: 'hi', mode: 'now', scheduleIso: null, channels: [ch('a'), ch('b')], clientId });

describe('createPost refused by a plan limit', () => {
  it('removes the empty post when no channel was saved', async () => {
    const f = fake(['POST_LIMIT: full']);
    await expect(make(f.sb)).rejects.toThrow('full');
    expect(f.deleted).toContain('posts:post1');
  });
  it('keeps a post that is already going out somewhere', async () => {
    const f = fake([null, 'POST_LIMIT: full']);
    await expect(make(f.sb)).rejects.toThrow('full');
    expect(f.deleted).not.toContain('posts:post1');
  });
  it('never removes a post that existed before', async () => {
    const f = fake(['POST_LIMIT: full'], true);
    await expect(make(f.sb, 'api:key')).rejects.toThrow('full');
    expect(f.deleted).not.toContain('posts:post1');
  });
});

describe('queueing a draft over the limit', () => {
  const sbWith = () => {
    const patches: Record<string, unknown>[] = [];
    const sb = {
      from: (table: string) => ({
        select: () => {
          const q: Record<string, unknown> = {
            eq: () => q,
            in: () => Promise.resolve({ data: [], error: null }),
            maybeSingle: async () => ({ data: { status: 'draft', scheduled_at: null } }),
          };
          return q;
        },
        update: (patch: Record<string, unknown>) => {
          if (table === 'posts') patches.push(patch);
          const err = table === 'post_targets' ? { message: 'POST_LIMIT: full' } : null;
          const q = { eq: () => q, in: () => Promise.resolve({ error: err }), then: (r: (v: unknown) => void) => r({ error: null }) };
          return q;
        },
      }),
    } as unknown as SupabaseClient;
    return { sb, patches };
  };

  it('puts the post back to a draft and says why', async () => {
    const { sb, patches } = sbWith();
    await expect(publishPostNow(sb, 'p')).rejects.toThrow(/^full$/);
    expect(patches.at(-1)).toEqual({ status: 'draft', scheduled_at: null });
  });
});

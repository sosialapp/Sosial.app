import { beforeEach, describe, expect, it, vi } from 'vitest';

// The whole comment sweep, with the database and Instagram faked: the comment
// count says "nothing new" while a new comment is already there.
const state = vi.hoisted(() => ({
  rule: true,
  paused: false,
  provider: 'instagram',
  readAgo: 20,
  reads: [] as (string | null)[],
  inserted: [] as any[],
}));

vi.mock('./db', () => ({
  readSecret: async () => 'token',
  deferJob: async () => undefined,
  callRpc: async () => null,
  rest: async (path: string, init?: { method?: string; body?: string }) => {
    if (path.startsWith('/rest/v1/connected_channels')) {
      return [{ id: 'ch', workspace_id: 'ws', provider: state.provider, external_id: 'acct', status: 'connected', instance_url: null,
        metadata: {}, channel_tokens: { access_token_secret_id: 's', refresh_token_secret_id: null, expires_at: null } }];
    }
    if (path.startsWith('/rest/v1/auto_reply_rules')) return state.rule ? [{ id: 'r' }] : [];
    if (path.startsWith('/rest/v1/auto_reply_settings')) return [{ workspace_id: 'ws', paused: state.paused, dry_run: false }];
    if (path.startsWith('/rest/v1/comment_posts') && !init) {
      return [{ external_id: 'post', comment_count: 0, posted_at: null, comments_synced_at: new Date(Date.now() - state.readAgo * 60_000).toISOString() }];
    }
    if (path.startsWith('/rest/v1/comments') && init?.method === 'POST') {
      state.inserted.push(...JSON.parse(init.body!));
      return [{ id: 'new' }];
    }
    return [];
  },
}));
vi.mock('./rest', () => ({ restPatch: async () => undefined }));
vi.mock('./adapters', () => ({
  adapterFor: () => ({
    capabilities: () => ({ comments: true, inbox: true }),
    listOwnPosts: async () => [{ externalId: 'post', commentCount: 0, url: null, text: null, thumbnail: null, mediaKind: null, postedAt: new Date(Date.now() - 3_600_000).toISOString() }],
    listComments: async (_a: unknown, _id: string, cursor: string | null) => {
      state.reads.push(cursor);
      return { cursor: 'more', items: [{ externalId: 'c1', parentExternalId: null, authorName: '@a', authorAvatar: null, authorExternalId: '1', body: 'price', createdAt: new Date().toISOString(), isOwn: false }] };
    },
  }),
}));

import { handleSyncComments } from './sync';

const sweep = () => handleSyncComments({ id: 1, kind: 'sync_comments', payload: { channel_id: 'ch' }, status: 'running', run_at: '', attempts: 1, max_attempts: 5 } as any);

describe('Instagram comment the count has not caught up with', () => {
  beforeEach(() => Object.assign(state, { rule: true, paused: false, provider: 'instagram', readAgo: 20, reads: [], inserted: [] }));

  it('is found for an account with a rule, in a single read', async () => {
    await sweep();
    expect(state.reads).toEqual([null]);
    expect(state.inserted.map((r) => r.external_id)).toEqual(['c1']);
  });

  it('costs nothing extra without a rule, when paused, too soon, or on another platform', async () => {
    for (const change of [{ rule: false }, { paused: true }, { readAgo: 5 }, { provider: 'facebook' }]) {
      Object.assign(state, { rule: true, paused: false, readAgo: 20, provider: 'instagram' }, change);
      await sweep();
      expect(state.reads, JSON.stringify(change)).toEqual([]);
    }
  });
});

import { beforeEach, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  failed: vi.fn(async () => {}),
  ready: vi.fn(async () => true),
  slot: vi.fn(),
  members: [] as { status: string }[],
}));

vi.mock('sharp', () => ({ default: () => ({}) }));
vi.mock('./logger', () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), err: vi.fn() }));
vi.mock('./db', async (orig) => ({
  ...(await orig<object>()),
  getPublishBundle: async () => ({
    target: { id: 't1', provider: 'substack', status: 'queued', caption: 'x', options: {} },
    post: { id: 'p1', body: 'x', workspace_id: 'w1', created_by: 'u1' },
    workspace: { owner_id: 'owner' },
    media: [],
    channel: { id: 'c1' },
  }),
  rest: async (path: string) =>
    path.includes('/workspace_members') ? m.members : [{ status: 'connected' }],
  claimPublishSlot: m.slot,
  markTargetReady: m.ready,
  markTargetFailed: m.failed,
}));

import { dispatch } from './dispatch.js';

const job = { id: 7, kind: 'publish_target', payload: { post_target_id: 't1' }, attempts: 1, max_attempts: 5 } as any;
beforeEach(() => {
  vi.clearAllMocks();
  m.members = [];
});

it('does not publish a queued post made by a removed member', async () => {
  m.members = [];
  await dispatch(job);
  expect(m.failed).toHaveBeenCalledWith('t1', expect.stringContaining('no longer a member'));
  expect(m.ready).not.toHaveBeenCalled();
  expect(m.slot).not.toHaveBeenCalled();
});

it('publishes normally when the creator is still an active member', async () => {
  m.members = [{ status: 'active' }];
  await dispatch(job);
  expect(m.failed).not.toHaveBeenCalled();
  expect(m.ready).toHaveBeenCalledWith('t1');
});

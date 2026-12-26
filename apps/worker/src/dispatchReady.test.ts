import { beforeEach, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  provider: 'substack',
  status: 'queued',
  channel: 'connected',
  ready: vi.fn(async () => true),
  sent: vi.fn(async () => {}),
  failed: vi.fn(async () => {}),
  slot: vi.fn(),
  waiting: [] as { id: string }[],
  push: vi.fn(async () => ({ sent: 1, devices: 1 })),
}));
vi.mock('sharp', () => ({ default: () => ({}) }));
vi.mock('./logger', () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), err: vi.fn() }));
vi.mock('./push', () => ({ sendPushToUser: m.push, sendPushBroadcast: vi.fn() }));
vi.mock('./db', async (orig) => ({
  ...(await orig<object>()),
  getPublishBundle: async () => ({
    target: { id: 't1', provider: m.provider, status: m.status, caption: 'x', options: {} },
    post: { body: 'x' }, media: [], channel: { id: 'c1' },
  }),
  rest: async (path: string) =>
    path.includes('/notifications') ? [{ title: 'Time to post on Substack', body: 'Hi', href: '/post?filter=queue' }]
      : path.includes('/post_targets') ? m.waiting
        : [{ status: m.channel }],
  claimPublishSlot: m.slot,
  markTargetReady: m.ready,
  markTargetSent: m.sent,
  markTargetFailed: m.failed,
}));

import { dispatch } from './dispatch.js';

const job = { id: 7, kind: 'publish_target', payload: { post_target_id: 't1' }, attempts: 1, max_attempts: 5 } as any;
beforeEach(() => {
  vi.clearAllMocks();
  m.status = 'queued';
});

it('a Substack post waits for the person instead of being published', async () => {
  await dispatch(job);
  expect(m.ready).toHaveBeenCalledWith('t1');
  expect(m.sent).not.toHaveBeenCalled();
  expect(m.failed).not.toHaveBeenCalled();
  expect(m.slot).not.toHaveBeenCalled();
});

it('does not remind twice when the job runs again', async () => {
  m.status = 'ready';
  await dispatch(job);
  expect(m.ready).not.toHaveBeenCalled();
});

const push = { id: 8, kind: 'push_user', payload: { user_id: 'u1', kind: 'target_ready', post_id: 'p1' }, attempts: 1, max_attempts: 5 } as any;

it('pushes the reminder while the post still waits', async () => {
  m.waiting = [{ id: 't1' }];
  await dispatch(push);
  expect(m.push).toHaveBeenCalledWith('u1', expect.objectContaining({ title: 'Time to post on Substack', urgent: true }));
});

it('stays quiet when it was posted already', async () => {
  m.waiting = [];
  await dispatch(push);
  expect(m.push).not.toHaveBeenCalled();
});

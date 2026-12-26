import { beforeEach, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  due: '',
  deferJob: vi.fn(async () => {}),
  failed: vi.fn(async () => {}),
  slot: vi.fn(),
}));
vi.mock('sharp', () => ({ default: () => ({}) }));
vi.mock('./logger', () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), err: vi.fn() }));
vi.mock('./db', async (orig) => ({
  ...(await orig<object>()),
  getPublishBundle: async () => ({
    target: { id: 't1', provider: 'x', status: 'queued', caption: 'x', options: {} },
    post: { body: 'x' }, media: [], channel: { id: 'c1' },
  }),
  rest: async (path: string) =>
    path.includes('/post_targets') ? [{ scheduled_at: m.due, updated_at: m.due }] : [{ status: 'inactive' }],
  claimPublishSlot: m.slot,
  deferJob: m.deferJob,
  markTargetFailed: m.failed,
}));

import { dispatch } from './dispatch.js';

const job = { id: 7, kind: 'publish_target', payload: { post_target_id: 't1' }, attempts: 1, max_attempts: 5 } as any;
beforeEach(() => vi.clearAllMocks());

it('waits while a channel has only just been paused', async () => {
  m.due = new Date(Date.now() - 60 * 60_000).toISOString();
  await dispatch(job);
  expect(m.deferJob).toHaveBeenCalledTimes(1);
  expect(m.failed).not.toHaveBeenCalled();
});

it('fails an old post instead of publishing it whenever the channel comes back', async () => {
  m.due = new Date(Date.now() - 7 * 60 * 60_000).toISOString();
  await dispatch(job);
  expect(m.failed).toHaveBeenCalledWith('t1', expect.stringContaining('paused'));
  expect(m.deferJob).not.toHaveBeenCalled();
  expect(m.slot).not.toHaveBeenCalled();
});

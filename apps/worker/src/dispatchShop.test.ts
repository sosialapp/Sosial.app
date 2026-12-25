import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  bundle: {} as any,
  publish: vi.fn(),
  deferJob: vi.fn(async () => {}),
  slot: vi.fn(async () => ({ allowed: true })),
  sent: vi.fn(async () => {}),
  failed: vi.fn(async () => {}),
}));

vi.mock('sharp', () => ({ default: () => ({}) }));
vi.mock('./logger', () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), err: vi.fn() }));
vi.mock('./db', async (orig) => ({
  ...(await orig<object>()),
  getPublishBundle: async () => m.bundle,
  rest: async () => [{ status: 'connected' }],
  channelDailyRemaining: async () => 5,
  claimPublishSlot: m.slot,
  deferJob: m.deferJob,
  markTargetSent: m.sent,
  markTargetFailed: m.failed,
}));
vi.mock('./rest', async (orig) => ({ ...(await orig<object>()), restPatch: vi.fn(async () => {}) }));
vi.mock('./tiktokShopPublish', async (orig) => ({ ...(await orig<object>()), publishShopPost: m.publish }));

import { dispatch } from './dispatch.js';
import { ShopPostError } from './tiktokShop.js';
import { ShopWait } from './tiktokShopPublish.js';

const job = { id: 7, kind: 'publish_target', payload: { post_target_id: 't1' }, attempts: 1, max_attempts: 5 } as any;

beforeEach(() => {
  vi.clearAllMocks();
  m.bundle = {
    target: { id: 't1', provider: 'tiktok_business', status: 'queued', caption: 'x', options: { ttShop: { productId: '1' } } },
    post: { body: 'x' },
    media: [],
    channel: { id: 'c1' },
  };
});

describe('shop video in the job queue', () => {
  it('settles with the live link', async () => {
    m.publish.mockResolvedValue({ remoteId: 'v1', remoteUrl: 'u' });
    await dispatch(job);
    expect(m.slot).toHaveBeenCalledTimes(1);
    expect(m.sent).toHaveBeenCalledWith('t1', 'v1', 'u');
  });

  it('parks while TikTok works, without failing or marking it sent', async () => {
    m.publish.mockRejectedValue(new ShopWait('2026-12-24T00:00:30Z'));
    await dispatch(job);
    expect(m.deferJob).toHaveBeenCalledWith(7, '2026-12-24T00:00:30Z');
    expect(m.failed).not.toHaveBeenCalled();
    expect(m.sent).not.toHaveBeenCalled();
  });

  it('takes no second place in the hourly window when it carries on', async () => {
    m.bundle.target.options.ttShopRun = { targetId: 't1', taskId: 'k' };
    m.publish.mockResolvedValue({ remoteId: 'v1', remoteUrl: 'u' });
    await dispatch(job);
    expect(m.slot).not.toHaveBeenCalled();
    expect(m.sent).toHaveBeenCalled();
  });

  it('goes by the error’s own retry rule, not the words in it', async () => {
    m.publish.mockRejectedValue(new ShopPostError('TikTok said: rate limit, please retry'));
    await expect(dispatch(job)).rejects.toThrow();
    expect(m.failed).toHaveBeenCalledTimes(1);
    expect(m.deferJob).not.toHaveBeenCalled();
    m.failed.mockClear();
    m.publish.mockRejectedValue(new ShopPostError('No answer.', 'transient'));
    await expect(dispatch(job)).rejects.toThrow();
    expect(m.failed).not.toHaveBeenCalled();
  });
});

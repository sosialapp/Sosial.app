import { beforeEach, describe, expect, it, vi } from 'vitest';

const { callRpc, rest, restPatch, messageCommenter } = vi.hoisted(() => ({
  callRpc: vi.fn(), rest: vi.fn(), restPatch: vi.fn(), messageCommenter: vi.fn(),
}));
vi.mock('./db', async (orig) => ({ ...(await orig<object>()), callRpc, rest, readSecret: async () => 'tok' }));
vi.mock('./rest', async (orig) => ({ ...(await orig<object>()), restPatch }));
vi.mock('./adapters', async (orig) => ({ ...(await orig<object>()), adapterFor: () => ({ messageCommenter }) }));

import { handleSendPrivateReply } from './sync';

const job = (attempts = 1) => ({
  id: 1, kind: 'send_private_reply', attempts, max_attempts: 3,
  payload: { comment_id: 'c1', channel_id: 'ch', text: 'Link' },
}) as any;
let comment: Record<string, unknown>;
const errors = () => restPatch.mock.calls.filter(([, , b]) => b.private_reply_error).length;

beforeEach(() => {
  vi.clearAllMocks();
  comment = { id: 'c1', external_id: 'x1', channel_id: 'ch', platform: 'instagram', kind: 'comment', private_reply_at: null };
  callRpc.mockResolvedValue({ ok: true });
  restPatch.mockResolvedValue(undefined);
  rest.mockImplementation(async (url: string) => (url.includes('/comments?')
    ? [comment]
    : [{ id: 'ch', workspace_id: 'w', provider: 'instagram', external_id: '9', status: 'connected', metadata: {}, channel_tokens: [{ access_token_secret_id: 's' }] }]));
});

describe('send_private_reply', () => {
  it('reports a message Instagram refuses', async () => {
    messageCommenter.mockRejectedValue(new Error('Instagram private reply: outside the allowed window'));
    await handleSendPrivateReply(job());
    expect(errors()).toBe(1);
  });

  it('reports nothing when it is sent', async () => {
    messageCommenter.mockResolvedValue({ externalId: 'm', sentAt: '2026-12-22T00:00:00Z', conversation: null });
    await handleSendPrivateReply(job());
    expect(errors()).toBe(0);
  });

  it('reports a network blip only after the last try', async () => {
    messageCommenter.mockRejectedValue(new Error('fetch failed'));
    await expect(handleSendPrivateReply(job(1))).rejects.toThrow();
    expect(errors()).toBe(0);
    await expect(handleSendPrivateReply(job(3))).rejects.toThrow();
    expect(errors()).toBe(1);
  });

  it('never sends a second message Meta would not take', async () => {
    comment.private_reply_at = '2026-12-22T00:00:00Z';
    await handleSendPrivateReply(job());
    expect(messageCommenter).not.toHaveBeenCalled();
  });
});

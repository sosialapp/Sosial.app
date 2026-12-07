import { afterEach, describe, expect, it } from 'vitest';
import { xInboxEnabled } from './xInbox';
import { providerCanReply } from './autoReply';
import { x } from './adapters/x';

declare const process: any;
const account = { externalId: '1', token: 't' } as any;

describe('X inbox switch (X_INBOX)', () => {
  afterEach(() => {
    delete process.env.X_INBOX;
  });

  it('is off by default (hosted service): no replies, DMs or reads on X', async () => {
    expect(xInboxEnabled()).toBe(false);
    expect(providerCanReply('comment', 'x')).toBe(false);
    expect(providerCanReply('message', 'x')).toBe(false);
    expect(x.capabilities()).toMatchObject({ inbox: false, comments: false });
    await expect(x.listConversations(account, null)).rejects.toThrow(/X_INBOX/);
    await expect(x.replyToComment(account, '9', { text: 'hi' })).rejects.toThrow(/X_INBOX/);
  });

  it('turns X replies and DMs on when set (self-hosted)', () => {
    process.env.X_INBOX = '1';
    expect(xInboxEnabled()).toBe(true);
    expect(providerCanReply('comment', 'x')).toBe(true);
    expect(providerCanReply('message', 'x')).toBe(true);
    expect(x.capabilities()).toMatchObject({ inbox: true, comments: true });
  });

  it('leaves the other networks unchanged', () => {
    expect(providerCanReply('comment', 'facebook')).toBe(true);
    expect(providerCanReply('message', 'threads')).toBe(false);
    process.env.X_INBOX = 'true';
    expect(providerCanReply('comment', 'linkedin')).toBe(false);
  });
});

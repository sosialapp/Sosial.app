import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SetupNeeded } from './http';
import { botIdOf, commentsChatOf, telegram, telegramSendError, webhookSecret } from './telegram';

const realFetch = globalThis.fetch;
const TOKEN = '12345:AAbbcc';

const account = {
  id: 'chan-uuid', workspaceId: 'w1', provider: 'telegram', externalId: '-1001',
  instanceUrl: null, displayId: '@news', metadata: { botUsername: 'newsbot' } as Record<string, unknown>, token: TOKEN,
};

type Route = Record<string, (body: any) => unknown>;

function stub(routes: Route) {
  const calls: { method: string; body: any }[] = [];
  globalThis.fetch = vi.fn(async (url: any, init: any) => {
    const method = String(url).split('/').pop() ?? '';
    const body = init?.body ? JSON.parse(init.body) : {};
    calls.push({ method, body });
    const handler = routes[method];
    const result = handler ? handler(body) : { ok: false, description: 'unexpected', error_code: 400 };
    return new Response(JSON.stringify(result), { status: 200 });
  }) as typeof fetch;
  return calls;
}

beforeEach(() => {
  vi.stubEnv('TELEGRAM_WEBHOOK_SECRET', 'shh');
  vi.stubEnv('WORKER_SUPABASE_URL', 'https://api.example');
  vi.stubEnv('TELEGRAM_WEBHOOK_URL', '');
});

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('telegram adapter', () => {
  it('reads the bot id from the token and derives a stable webhook secret', async () => {
    expect(botIdOf(TOKEN)).toBe('12345');
    expect(() => botIdOf('garbage')).toThrow(/reconnect/);
    const a = await webhookSecret('shh', '12345');
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(await webhookSecret('shh', '12345')).toBe(a);
    expect(await webhookSecret('shh', '999')).not.toBe(a);
  });

  it('finds where comments live', () => {
    expect(commentsChatOf({ type: 'channel', linked_chat_id: -2002 })).toBe('-2002');
    expect(commentsChatOf({ type: 'channel' })).toBeNull();
    expect(commentsChatOf({ type: 'supergroup', id: -3003 })).toBe('-3003');
  });

  it('registers the webhook for DMs without asking about the group', async () => {
    const calls = stub({
      getWebhookInfo: () => ({ ok: true, result: { url: '' } }),
      setWebhook: () => ({ ok: true, result: true }),
    });
    const meta = await telegram.prepare!(account, 'inbox');
    expect(calls.map((c) => c.method)).toEqual(['getWebhookInfo', 'setWebhook']);
    expect(calls[1].body).toMatchObject({
      url: 'https://api.example/functions/v1/telegram-webhook?bot=12345',
      secret_token: await webhookSecret('shh', '12345'),
    });
    expect(meta).toMatchObject({ botId: '12345', tgWebhookUrl: 'https://api.example/functions/v1/telegram-webhook?bot=12345' });
  });

  it('will not take over a bot another app listens to', async () => {
    stub({ getWebhookInfo: () => ({ ok: true, result: { url: 'https://other.app/hook' } }) });
    await expect(telegram.prepare!(account, 'inbox')).rejects.toBeInstanceOf(SetupNeeded);
  });

  it('asks for the bot to be an admin in the discussion group', async () => {
    stub({
      getWebhookInfo: () => ({ ok: true, result: { url: '' } }),
      setWebhook: () => ({ ok: true, result: true }),
      getChat: () => ({ ok: true, result: { id: -1001, type: 'channel', linked_chat_id: -2002 } }),
      getChatMember: () => ({ ok: true, result: { status: 'member' } }),
    });
    const err = await telegram.prepare!(account, 'comments').catch((e) => e);
    expect(err).toBeInstanceOf(SetupNeeded);
    expect(err.message).toMatch(/Make @newsbot an admin in the channel's discussion group/);
  });

  it('says when the channel has no discussion group', async () => {
    stub({
      getWebhookInfo: () => ({ ok: true, result: { url: '' } }),
      setWebhook: () => ({ ok: true, result: true }),
      getChat: () => ({ ok: true, result: { id: -1001, type: 'channel' } }),
    });
    await expect(telegram.prepare!(account, 'comments')).rejects.toThrow(/add a discussion group/);
  });

  it('remembers the group once the bot is an admin, then skips the checks', async () => {
    stub({
      getWebhookInfo: () => ({ ok: true, result: { url: '' } }),
      setWebhook: () => ({ ok: true, result: true }),
      getChat: () => ({ ok: true, result: { id: -1001, type: 'channel', linked_chat_id: -2002 } }),
      getChatMember: () => ({ ok: true, result: { status: 'administrator' } }),
    });
    const meta = await telegram.prepare!(account, 'comments');
    expect(meta).toMatchObject({ tgCommentsChatId: '-2002' });
    const calls = stub({});
    expect(await telegram.prepare!({ ...account, metadata: { ...account.metadata, ...meta } }, 'comments')).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('has nothing to pull: the webhook writes the rows', async () => {
    expect(await telegram.listConversations(account, null)).toEqual({ items: [], cursor: null });
    expect(await telegram.listComments(account, '5', null)).toEqual({ items: [], cursor: null });
  });

  it('replies in the group under the comment, with a channel-scoped id', async () => {
    const calls = stub({ sendMessage: () => ({ ok: true, result: { message_id: 77, date: 1764583200 } }) });
    const res = await telegram.replyToComment(account, 'chan-uuid:-2002:55', { text: 'Thanks!' });
    expect(calls[0].body).toEqual({
      chat_id: '-2002', text: 'Thanks!', reply_parameters: { message_id: 55, allow_sending_without_reply: true },
    });
    expect(res).toEqual({ externalId: 'chan-uuid:-2002:77', sentAt: '2025-12-01T10:00:00.000Z' });
  });

  it('sends DMs to the private chat', async () => {
    const calls = stub({ sendMessage: () => ({ ok: true, result: { message_id: 8, date: 1764583200 } }) });
    const res = await telegram.sendMessage(account, 'chan-uuid:4242', { text: 'Hi' }, '4242');
    expect(calls[0].body).toEqual({ chat_id: '4242', text: 'Hi' });
    expect(res.externalId).toBe('8');
  });

  it('explains that bots cannot start conversations', async () => {
    stub({ sendMessage: () => ({ ok: false, error_code: 403, description: "Forbidden: bot can't initiate conversation with a user" }) });
    await expect(telegram.sendMessage(account, 'chan-uuid:4242', { text: 'Hi' }, null))
      .rejects.toThrow(/only message people who started the bot first/);
    expect(telegramSendError('X', new Error('plain')).message).toBe('plain');
  });
});

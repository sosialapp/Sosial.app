/**
 * Telegram adapter: bot private chats (DMs) and the comments in a channel's
 * linked discussion group, through the Bot API (https://core.telegram.org/bots/api).
 *
 * The Bot API has no history read: a bot only sees updates as they arrive.
 * So the telegram-webhook edge function writes conversations, messages and
 * comments as Telegram pushes them, and this adapter:
 *   - prepare():  registers that webhook for the bot (setWebhook, with a
 *                 secret token) and checks the discussion group setup
 *   - send/reply: sendMessage (reply_parameters for comment replies)
 *   - list*:      empty pages (nothing to pull)
 *
 * Limits the user must hear about, in plain words:
 *   - a bot can only message people who started it first
 *   - comments need a discussion group linked to the channel, with the bot
 *     as an admin there (otherwise Telegram does not deliver them)
 *
 * Stored ids (unique per Sosial channel, so two workspaces sharing a bot
 * never collide):
 *   conversation "<channel uuid>:<private chat id>"
 *   comment      "<channel uuid>:<group chat id>:<message id>"
 */
import { env } from '../env';
import { httpJson, SetupNeeded } from './http';
import type {
  Account, Page, NormalizedConversation, NormalizedMessage, NormalizedComment,
  SendResult, Capabilities, InboxAdapter, DirectResult,
} from './types';

const API = 'https://api.telegram.org';
const MAX_TEXT = 4096;
/** Setup is re-checked at most this often once it passed. */
const RECHECK_MS = 60 * 60 * 1000;
const UPDATES = ['message', 'edited_message', 'channel_post'];

export function botIdOf(token: string): string {
  const id = String(token ?? '').split(':')[0];
  if (!/^\d+$/.test(id)) throw new Error('Telegram bot token is malformed, reconnect the channel in Connect.');
  return id;
}

/** Secret token Telegram sends back in X-Telegram-Bot-Api-Secret-Token.
 *  Same derivation as supabase/functions/telegram-webhook. */
export async function webhookSecret(secret: string, botId: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(`telegram:${botId}`)));
  return Array.from(sig).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function webhookBase(): string {
  const explicit = env('TELEGRAM_WEBHOOK_URL');
  if (explicit) return explicit.replace(/\?.*$/, '');
  const supa = env('WORKER_SUPABASE_URL').replace(/\/+$/, '');
  return supa ? `${supa}/functions/v1/telegram-webhook` : '';
}

async function bot(token: string, method: string, payload: Record<string, unknown>): Promise<any> {
  const r = await httpJson({
    provider: 'telegram',
    method: 'POST',
    url: `${API}/bot${token}/${method}`,
    body: payload,
  });
  if (r.data?.ok === true) return r.data.result;
  const code = Number(r.data?.error_code ?? r.status);
  const detail = String(r.data?.description ?? `HTTP ${r.status}`);
  throw new TelegramError(code, detail);
}

class TelegramError extends Error {
  constructor(readonly code: number, readonly detail: string) { super(detail); }
}

/** Bot API refusals into what the person should do about them. */
export function telegramSendError(label: string, e: unknown): Error {
  if (!(e instanceof TelegramError)) return e instanceof Error ? e : new Error(String(e));
  const d = e.detail;
  if (e.code === 401) return new Error(`${label}: the Telegram bot token was revoked (401), reconnect the channel with a new token from @BotFather.`);
  if (/bot was blocked by the user/i.test(d)) return new Error(`${label}: this person blocked the bot, so Telegram will not deliver messages to them.`);
  if (/can't initiate conversation|chat not found|user is deactivated/i.test(d)) {
    return new Error(`${label}: Telegram bots can only message people who started the bot first. Ask them to open your bot and press Start.`);
  }
  if (/not enough rights|have no rights|CHAT_WRITE_FORBIDDEN|bot is not a member/i.test(d)) {
    return new Error(`${label}: the bot cannot write in the discussion group. Make it an admin there.`);
  }
  return new Error(`${label}: ${d}`);
}

/** Where comments live: the channel's discussion group, or the group itself
 *  when the connected destination is a group. */
export function commentsChatOf(chat: any): string | null {
  const type = String(chat?.type ?? '');
  if (type === 'channel') return chat?.linked_chat_id ? String(chat.linked_chat_id) : null;
  if (type === 'group' || type === 'supergroup') return String(chat?.id ?? '') || null;
  return null;
}

function none<T>(): Page<T> {
  return { items: [], cursor: null };
}

export const telegram: InboxAdapter = {
  capabilities(): Capabilities {
    return { inbox: true, comments: true, hideComment: false, deleteComment: false };
  },

  async prepare(account, kind) {
    const meta = account.metadata ?? {};
    const botId = botIdOf(account.token);
    const secret = env('TELEGRAM_WEBHOOK_SECRET');
    const base = webhookBase();
    if (!secret || !base) {
      throw new SetupNeeded(
        'Telegram messages and comments need TELEGRAM_WEBHOOK_SECRET on the worker and the telegram-webhook function. Add the same value to both, then refresh.',
      );
    }
    const url = `${base}?bot=${botId}`;
    const fresh = (key: string) => Date.now() - (Date.parse(String(meta[key] ?? '')) || 0) < RECHECK_MS;
    const out: Record<string, unknown> = {};
    if (!(meta.botId === botId && meta.tgWebhookUrl === url && fresh('tgWebhookAt'))) {
      await ensureWebhook(account.token, url, base, await webhookSecret(secret, botId));
      Object.assign(out, { botId, tgWebhookUrl: url, tgWebhookAt: new Date().toISOString() });
    }
    // Direct messages need only the webhook; comments need the group too.
    if (kind === 'inbox' || (meta.tgCommentsChatId && fresh('tgCheckedAt'))) {
      return Object.keys(out).length ? out : null;
    }
    const group = await checkCommentsGroup(account, botId);
    return { ...out, tgCommentsChatId: group, tgCheckedAt: new Date().toISOString() };
  },

  // The webhook writes everything as it arrives; the Bot API keeps no history.
  async listConversations(): Promise<Page<NormalizedConversation>> { return none(); },
  async listMessages(): Promise<Page<NormalizedMessage>> { return none(); },
  async listComments(): Promise<Page<NormalizedComment>> { return none(); },

  async sendMessage(account, conversationId, content, recipientId): Promise<SendResult> {
    const text = content.text.trim();
    if (!text) throw new Error('Telegram message is empty.');
    if (text.length > MAX_TEXT) throw new Error(`Telegram messages are limited to ${MAX_TEXT} characters.`);
    const chatId = recipientId || String(conversationId).split(':').pop() || '';
    if (!/^-?\d+$/.test(chatId)) throw new Error('Telegram conversation is missing its chat, refresh the inbox.');
    try {
      const msg = await bot(account.token, 'sendMessage', { chat_id: chatId, text });
      return { externalId: String(msg?.message_id ?? ''), sentAt: new Date(Number(msg?.date ?? 0) * 1000 || Date.now()).toISOString() };
    } catch (e) {
      throw telegramSendError('Telegram message', e);
    }
  },

  /** A private bot message to the commenter. Telegram only delivers it when
   *  they have started the bot; the error says so otherwise. */
  async messageCommenter(account, comment, content): Promise<DirectResult> {
    const userId = String(comment.authorExternalId ?? '');
    if (!/^\d+$/.test(userId)) {
      throw new Error('Telegram: Sosial does not know who wrote that comment yet (comments from before 14 Dec, or posted as a channel).');
    }
    return telegramDm(account, userId, comment.authorName ?? 'Telegram user', content.text);
  },

  /** Bots cannot look people up by @username, so a new chat needs the
   *  person's numeric id, which they get by starting the bot. */
  async startConversation(account, recipient, content): Promise<DirectResult> {
    const id = String(recipient ?? '').trim();
    if (!/^\d+$/.test(id)) {
      throw new Error('Telegram bots can only message people who started the bot. Ask them to open your bot and press Start, then answer them in the inbox.');
    }
    return telegramDm(account, id, `Telegram user ${id}`, content.text);
  },

  async replyToComment(account, commentId, content): Promise<SendResult> {
    const text = content.text.trim();
    if (!text) throw new Error('Telegram reply is empty.');
    if (text.length > MAX_TEXT) throw new Error(`Telegram messages are limited to ${MAX_TEXT} characters.`);
    const parts = String(commentId).split(':');
    const messageId = parts.pop() ?? '';
    const chatId = parts.pop() ?? '';
    if (!/^\d+$/.test(messageId) || !/^-?\d+$/.test(chatId)) {
      throw new Error('That Telegram comment id is not one Sosial stored, refresh the comments.');
    }
    try {
      const msg = await bot(account.token, 'sendMessage', {
        chat_id: chatId,
        text,
        reply_parameters: { message_id: Number(messageId), allow_sending_without_reply: true },
      });
      return {
        externalId: `${account.id}:${chatId}:${msg?.message_id ?? ''}`,
        sentAt: new Date(Number(msg?.date ?? 0) * 1000 || Date.now()).toISOString(),
      };
    } catch (e) {
      throw telegramSendError('Telegram reply', e);
    }
  },
};

/** Point the bot's updates at telegram-webhook, unless another app owns them. */
async function ensureWebhook(token: string, url: string, base: string, secretToken: string): Promise<void> {
  let info: any;
  try {
    info = await bot(token, 'getWebhookInfo', {});
  } catch (e) {
    throw telegramSendError('Telegram', e);
  }
  const current = String(info?.url ?? '');
  if (current && current !== url && !current.startsWith(base)) {
    throw new SetupNeeded(
      'This Telegram bot already sends its updates to another app, so Sosial cannot receive messages or comments. Use a bot made only for Sosial (or remove the other webhook), then refresh.',
    );
  }
  // setWebhook again even when the url matches: it is cheap, and it keeps the
  // secret token in step if TELEGRAM_WEBHOOK_SECRET was rotated.
  try {
    await bot(token, 'setWebhook', { url, secret_token: secretToken, allowed_updates: UPDATES });
  } catch (e) {
    throw telegramSendError('Telegram webhook', e);
  }
}

/** The discussion group id, once the bot is an admin there. */
async function checkCommentsGroup(account: Account, botId: string): Promise<string> {
  const meta = account.metadata ?? {};
  const handle = meta.botUsername ? `@${String(meta.botUsername).replace(/^@/, '')}` : 'your bot';
  let chat: any;
  try {
    chat = await bot(account.token, 'getChat', { chat_id: account.externalId });
  } catch (e) {
    throw telegramSendError('Telegram channel', e);
  }
  const group = commentsChatOf(chat);
  if (!group) {
    throw new SetupNeeded(
      `Comments are off for this Telegram channel. In the channel settings add a discussion group, make ${handle} an admin there, then refresh. Direct messages to ${handle} still work.`,
    );
  }
  // Telegram only delivers group messages to a bot that is an admin there
  // (or has privacy mode off, which most bots do not).
  let member: any = null;
  try {
    member = await bot(account.token, 'getChatMember', { chat_id: group, user_id: Number(botId) });
  } catch {
    member = null;
  }
  const status = String(member?.status ?? '');
  if (status !== 'administrator' && status !== 'creator') {
    throw new SetupNeeded(
      `Make ${handle} an admin in the channel's discussion group so Sosial can read and answer comments, then refresh.`,
    );
  }
  return group;
}

async function telegramDm(account: Account, chatId: string, name: string, text: string): Promise<DirectResult> {
  const body = text.trim();
  if (!body) throw new Error('Telegram message is empty.');
  if (body.length > MAX_TEXT) throw new Error(`Telegram messages are limited to ${MAX_TEXT} characters.`);
  try {
    const msg = await bot(account.token, 'sendMessage', { chat_id: chatId, text: body });
    return {
      externalId: String(msg?.message_id ?? ''),
      sentAt: new Date(Number(msg?.date ?? 0) * 1000 || Date.now()).toISOString(),
      // Same id the webhook files private chats under.
      conversation: { externalId: `${account.id}:${chatId}`, participantExternalId: chatId, participantName: name },
    };
  } catch (e) {
    throw telegramSendError('Telegram message', e);
  }
}

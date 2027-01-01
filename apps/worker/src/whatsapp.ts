/**
 * WhatsApp in the worker (p364): answer a customer, keep the files they send,
 * and look at each number once a day. Messages come in through the
 * whatsapp-webhook function, never from here.
 */
import type { Job } from './db';
import { callRpc, readSecret, rest, updateSecret } from './db';
import { env } from './env';
import { info, warn } from './logger';
import { restPatch } from './rest';
import { r2Configured, r2GetObject, r2Key, r2PutObject, r2Remove } from './storage';
import { whatsappError, whatsappSignedOut } from './whatsappErrors';
import { listTemplates, templateMessage, type StoredTemplate } from './whatsappTemplates';
import { AWAY_EVERY_HOURS, STOP_TEXT, WELCOME_AFTER_DAYS, choicesOf, fileFits, fillText, metaMessage, pickReply, readConfig, type AutoReply } from './whatsappRules';

const GRAPH = 'https://graph.facebook.com/v27.0';
export const CHAT_FILES = 'chat-files';
/** Bigger files stay on the phone: the worker holds one in memory at a time. */
const MAX_BYTES = 50 * 1024 * 1024;
/** Meta took nothing and says so: the only refusals worth another try. */
const HELD = new Set([4, 80007, 130429, 131056]);
const RENEW_BEFORE_MS = 30 * 24 * 3600 * 1000;

export interface Channel {
  id: string;
  workspace_id: string;
  external_id: string;
  status: string;
  metadata: Record<string, any> | null;
  token: string;
  secretId: string;
  expiresAt: string | null;
}

export async function loadNumber(id: string): Promise<Channel | null> {
  const rows = await rest<any[]>(
    `/rest/v1/connected_channels?id=eq.${encodeURIComponent(id)}&provider=eq.whatsapp` +
      '&select=id,workspace_id,external_id,status,metadata,channel_tokens(access_token_secret_id,expires_at)',
  );
  const c = rows?.[0];
  if (!c) return null;
  const t = Array.isArray(c.channel_tokens) ? c.channel_tokens[0] : c.channel_tokens;
  const secretId = String(t?.access_token_secret_id ?? '');
  const token = secretId ? (await readSecret(secretId)) ?? '' : '';
  return { ...c, token, secretId, expiresAt: t?.expires_at ?? null };
}

export interface Answer {
  /** Null: no answer, so nobody knows whether Meta acted on it. */
  status: number | null;
  body: any;
  code: number;
}

export async function graph(method: string, path: string, token: string, data?: unknown): Promise<Answer> {
  try {
    const r = await fetch(`${GRAPH}/${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(data ? { 'Content-Type': 'application/json' } : {}) },
      ...(data ? { body: JSON.stringify(data) } : {}),
      signal: AbortSignal.timeout(20_000),
    });
    const body: any = await r.json().catch(() => null);
    return { status: r.status, body, code: body?.error ? Number(body.error.code ?? -1) : 0 };
  } catch {
    return { status: null, body: null, code: -1 };
  }
}

export const inWords = (a: Answer): string =>
  whatsappError(a.code, String(a.body?.error?.error_data?.details || a.body?.error?.message || ''));

/** The login is gone: only connecting again helps, so say it once. */
export async function signedOut(c: Channel): Promise<void> {
  const reason = whatsappError(190);
  await restPatch('connected_channels', c.id, { status: 'expired', last_error: reason });
  if (c.status === 'connected') {
    await callRpc('notify_channel_expired', { p_workspace_id: c.workspace_id, p_channel_id: c.id, p_provider: 'whatsapp', p_reason: reason }).catch(() => undefined);
  }
  warn(`whatsapp ${c.external_id}: login refused, marked expired`);
}

/* --------------------------------- sending -------------------------------- */

/** A file a person sends from Sosial (p371), as inbox-send checked it. */
export interface ChatFile {
  type: 'image' | 'video' | 'audio' | 'document';
  mime: string;
  name: string;
  path: string;
}

/** Hands the file to Meta first. Nothing has reached the customer yet, so
 *  every problem here is a plain "not sent". */
export async function upload(c: Channel, f: ChatFile, shared: boolean): Promise<{ id: string } | { error: string; code: number }> {
  // A template's own file may sit in the folder of another number of this team.
  const [, team, number] = f.path.split('/');
  const ours = number === c.id || (shared && team === c.workspace_id);
  const bytes = r2Configured() && ours && !f.path.includes('..') ? await r2GetObject(r2Key(CHAT_FILES, f.path)) : null;
  if (!bytes?.byteLength) return { error: 'The file did not arrive in Sosial. Add it again.', code: -1 };
  if (bytes.byteLength > MAX_BYTES) return { error: 'This file is too big for WhatsApp.', code: -1 };
  const form = new FormData();
  form.set('messaging_product', 'whatsapp');
  form.set('type', f.mime);
  form.set('file', new Blob([new Uint8Array(bytes)], { type: f.mime }), f.name);
  const r = await fetch(`${GRAPH}/${c.external_id}/media`, {
    method: 'POST', headers: { Authorization: `Bearer ${c.token}` }, body: form, signal: AbortSignal.timeout(90_000),
  });
  const body: any = await r.json().catch(() => null);
  if (body?.id) return { id: String(body.id) };
  const code = Number(body?.error?.code ?? -1);
  return { error: body?.error ? inWords({ status: r.status, body, code }) : 'WhatsApp did not take the file. Send it again.', code };
}

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The row in the chat, and who it goes to. */
interface Start {
  again?: boolean;
  refused?: boolean;
  no?: string;
  message?: string;
  phone?: string | null;
  user?: string | null;
  /** What a template looks like right now (p375). */
  template?: StoredTemplate;
}
/** Meta's words for a message; `media` is the file's id there. */
type Words = (media?: string) => Record<string, unknown>;

/**
 * One reply. The database row comes first, so the reply shows at once and a
 * job that comes back finds it and stops: a customer must never get the same
 * message twice. When Meta does not answer, the row stays "sending" until its
 * delivery mark arrives, or the upkeep says after ten minutes that we do not know.
 */
export async function sendWhatsapp(job: Job, conversationId: string, channelId: string, text: string, file?: ChatFile, reply?: string, waits = [2_000, 6_000]): Promise<void> {
  const start = await callRpc<Start>(
    'whatsapp_send_start', { p_conversation: conversationId, p_job: job.id, p_text: text, ...(file ? { p_file: file } : {}), ...(reply ? { p_reply: reply } : {}) });
  if (!start || start.again || start.refused || !start.message) return;
  await deliver(start, channelId, (media) => ({
    // The message this one answers (p379).
    ...(reply ? { context: { message_id: reply } } : {}),
    ...metaMessage(text, [], '', file, media),
  }), file, waits);
}

/** A template a person sent from a chat (p375), as inbox-send checked it. */
export interface TemplateJob {
  id: string;
  values: Record<string, string>;
  extra: Record<string, unknown>;
}

/** As sendWhatsapp, for a template: it may go out when the 24 hours are over. */
export async function sendTemplate(job: Job, conversationId: string, channelId: string, text: string, t: TemplateJob, file?: ChatFile, waits = [2_000, 6_000]): Promise<void> {
  const start = await callRpc<Start>('whatsapp_template_start', {
    p_conversation: conversationId, p_job: job.id, p_template: t.id, p_text: text, p_extra: t.extra ?? {}, p_file: file ?? null,
  });
  const stored = start?.template;
  if (!start?.message || start.again || start.refused || !stored) return;
  await deliver(start, channelId, (media) => templateMessage(stored, t.values ?? {}, file, media), file, waits);
}

async function deliver(start: Start, channelId: string, words: Words, file: ChatFile | null | undefined, waits: number[]): Promise<void> {
  const done = (external: string | null, error: string | null) =>
    callRpc('whatsapp_send_result', { p_message: start.message, p_external: external, p_error: error });

  // Nothing has left yet, so a problem up to here is a plain "not sent".
  let c: Channel | null = null;
  try {
    c = await loadNumber(channelId);
  } catch (e: any) {
    warn(`whatsapp send ${start.message}: ${String(e?.message ?? e).slice(0, 160)}`);
  }
  if (!c?.token) return void (await done(null, c ? whatsappError(190) : 'Sosial could not send this. Send it again.'));
  if (!start.phone && !start.user) return void (await done(null, whatsappError(131026)));

  let media: string | undefined;
  if (file) {
    const up = await upload(c, file, !!start.template).catch((e: any) => {
      warn(`whatsapp file ${start.message}: ${String(e?.message ?? e).slice(0, 160)}`);
      return { error: 'Sosial could not send this file. Send it again.', code: -1 };
    });
    if ('error' in up) {
      await done(null, up.error);
      if (whatsappSignedOut(up.code)) await signedOut(c);
      return;
    }
    media = up.id;
  }
  const what = words(media);

  for (let i = 0; ; i++) {
    const a = await graph('POST', `${c.external_id}/messages`, c.token, {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      ...(start.phone ? { to: start.phone } : { recipient: start.user }),
      ...what,
      biz_opaque_callback_data: start.message,
    });
    const id = String(a.body?.messages?.[0]?.id ?? '');
    if (id) {
      try {
        await done(id, null);
      } catch (e: any) {
        // It is sent. The delivery mark carries our id and settles the row.
        warn(`whatsapp send ${start.message}: sent, not saved (${String(e?.message ?? e).slice(0, 120)})`);
      }
      return;
    }
    if (a.status === null || !a.body?.error) {
      warn(`whatsapp send ${start.message}: no clear answer (${a.status ?? 'none'}), waiting for the delivery mark`);
      return;
    }
    if (HELD.has(a.code) && i < waits.length) {
      await pause(waits[i]);
      continue;
    }
    await done(null, inWords(a));
    if (whatsappSignedOut(a.code)) await signedOut(c);
    warn(`whatsapp send ${start.message}: refused (${a.code})`);
    return;
  }
}

/** A reaction, or "" to take it back. Sending it twice changes nothing, so a
 *  job may simply run again. No callback id: a refusal must not mark the
 *  customer's own message as failed. */
export async function reactWhatsapp(channelId: string, r: { message: string; emoji: string }): Promise<void> {
  const to = await callRpc<{ target: string; phone: string | null; user: string | null } | null>('whatsapp_react_start', { p_message: r.message });
  if (!to?.target || (!to.phone && !to.user)) return;
  const done = (error: string | null) => callRpc('whatsapp_react_result', { p_message: r.message, p_emoji: r.emoji, p_error: error });
  const c = await loadNumber(channelId);
  if (!c?.token || c.status !== 'connected') return void (await done(whatsappError(190)));
  const a = await graph('POST', `${c.external_id}/messages`, c.token, {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    ...(to.phone ? { to: to.phone } : { recipient: to.user }),
    type: 'reaction',
    reaction: { message_id: to.target, emoji: r.emoji },
  });
  if (a.body?.messages?.[0]?.id) return void (await done(null));
  await done(a.body?.error ? inWords(a) : 'WhatsApp did not answer. Try again.');
  if (whatsappSignedOut(a.code) && a.body?.error) await signedOut(c);
}

/* ---------------------------- automatic replies --------------------------- */

/** Older messages (Meta was late, or we were down) wait for a person. */
const AUTO_WITHIN_MS = 15 * 60_000;

/**
 * One customer message, looked at once (p372). Which reply it gets is decided
 * in whatsappRules; whether one may go out at all is decided by the database.
 */
export async function handleWhatsappAuto(job: Job, waits = [2_000, 6_000]): Promise<void> {
  const id = String(job.payload?.target_id ?? '');
  const rows = await rest<any[]>(
    `/rest/v1/messages?id=eq.${encodeURIComponent(id)}&direction=eq.in` +
      '&select=id,body,sent_at,source,extra,conversation_id,conversations!inner(channel_id,platform,participant_name)',
  );
  const m = rows?.[0];
  const chat = m?.conversations;
  if (chat?.platform !== 'whatsapp' || m.source === 'import' || m.extra?.deleted) return;
  const at = new Date(m.sent_at).getTime();
  if (Date.now() - at > AUTO_WITHIN_MS) return;
  const auto = await rest<any[]>(`/rest/v1/whatsapp_auto?channel_id=eq.${chat.channel_id}&is_on=is.true&select=config`);
  if (!auto?.[0]) return;
  const cfg = readConfig(auto[0].config);

  const since = (ms: number) => encodeURIComponent(new Date(at - ms).toISOString());
  const [before, away] = await Promise.all([
    rest<any[]>(`/rest/v1/messages?conversation_id=eq.${m.conversation_id}&id=neq.${m.id}&sent_at=gte.${since(WELCOME_AFTER_DAYS * 86_400_000)}&sent_at=lte.${since(0)}&select=id&limit=1`),
    rest<any[]>(`/rest/v1/whatsapp_auto_log?conversation_id=eq.${m.conversation_id}&reply=eq.away&at=gte.${since(AWAY_EVERY_HOURS * 3_600_000)}&select=id&limit=1`),
  ]);
  const pick = pickReply(cfg, { text: String(m.body ?? ''), press: m.extra?.press ?? null, isNew: !before?.length, awaySent: !!away?.length, now: new Date() });
  if (pick.do === 'nothing') return;

  const reply: Pick<AutoReply, 'id' | 'text' | 'menu'> & Partial<AutoReply> = pick.do === 'reply' ? pick.reply
    : pick.do === 'person' ? { id: 'person', text: cfg.person.text, menu: '' } : { id: 'stop', text: STOP_TEXT, menu: '' };
  const text = fillText(reply.text, chat.participant_name);
  const choices = pick.do === 'reply' ? choicesOf(cfg, pick.reply) : [];
  const file = reply.file && fileFits(reply.file, choices.length) ? reply.file : null;
  const start = await callRpc<Start>('whatsapp_auto_start', {
    p_incoming: m.id, p_job: job.id, p_reply: reply.id, p_text: text, p_file: file,
    p_extra: choices.length ? { choices: choices.map((c) => c.title) } : {},
  });
  // Their wish counts even when no reply may go out.
  if (pick.do !== 'reply') await callRpc('whatsapp_auto_stop', { p_incoming: m.id, p_why: pick.do === 'stop' ? 'customer' : 'person' });
  if (start?.no) info(`whatsapp auto ${m.id}: ${reply.id} not sent (${start.no})`);
  if (!start?.message) return;
  await deliver(start, chat.channel_id, (media) => metaMessage(text, choices, reply.menu, file, media), file, waits);
}

/* ---------------------------------- files --------------------------------- */

const EXT: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
  'video/mp4': 'mp4', 'video/3gpp': '3gp', 'video/quicktime': 'mov',
  'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/amr': 'amr',
  'application/pdf': 'pdf',
};
/** Only these open in the browser. Anything else (a web page, say) downloads. */
export const safeType = (mime: string): string => (EXT[mime] ? mime : 'application/octet-stream');

/** Meta's file links only: the login goes out with the request. */
export function metaFileHost(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const u = new URL(url);
  return u.protocol === 'https:' && /(^|\.)(fbsbx\.com|facebook\.com|fbcdn\.net|whatsapp\.net)$/.test(u.hostname);
}

const mediaEnv = () => env('MEDIA_ENV', 'prod').replace(/[^\w-]/g, '') || 'prod';

type Got = { bytes: Buffer; mime: string } | { gone: string };

async function download(c: Channel, mediaId: string): Promise<Got> {
  const meta = await graph('GET', `${encodeURIComponent(mediaId)}?phone_number_id=${c.external_id}`, c.token);
  if (meta.status === null || (!meta.body?.url && (meta.status >= 500 || HELD.has(meta.code)))) throw new Error('Meta did not answer for a file');
  if (!meta.body?.url) return { gone: 'This file is not available any more. Check your phone.' };
  const big = 'This file is too big to show here. Open it on your phone.';
  if (Number(meta.body.file_size ?? 0) > MAX_BYTES) return { gone: big };
  if (!metaFileHost(String(meta.body.url))) return { gone: 'This file could not be opened. Check your phone.' };
  const r = await fetch(String(meta.body.url), { headers: { Authorization: `Bearer ${c.token}`, 'User-Agent': 'Sosial' }, signal: AbortSignal.timeout(60_000) });
  if (r.status >= 500 || r.status === 429) throw new Error(`file download ${r.status}`);
  if (!r.ok) return { gone: 'This file is not available any more. Check your phone.' };
  if (Number(r.headers.get('content-length') ?? 0) > MAX_BYTES) return { gone: big };
  const bytes = Buffer.from(await r.arrayBuffer());
  if (bytes.byteLength > MAX_BYTES) return { gone: big };
  return { bytes, mime: String(meta.body.mime_type ?? '').split(';')[0].trim().toLowerCase() };
}

export async function handleWhatsappMedia(job: Job): Promise<void> {
  const channelId = String(job.payload?.channel_id ?? '');
  if (Array.isArray(job.payload?.remove)) {
    for (const path of job.payload.remove as unknown[]) {
      const p = String(path ?? '');
      // Only ever inside this number's own folder.
      if (p.split('/')[2] === channelId && !p.includes('..') && r2Configured()) await r2Remove(r2Key(CHAT_FILES, p));
    }
    return;
  }
  const messageId = String(job.payload?.message_id ?? '');
  const rows = await rest<any[]>(`/rest/v1/messages?id=eq.${encodeURIComponent(messageId)}&select=id,attachments,conversations!inner(channel_id)`);
  const files = (Array.isArray(rows?.[0]?.attachments) ? rows[0].attachments : [])
    .filter((a: any) => a?.media_id && a.state !== 'ready' && a.state !== 'failed');
  if (!files.length || rows[0].conversations?.channel_id !== channelId) return;
  const c = await loadNumber(channelId);
  if (!c) return;
  const patch = (mediaId: string, set: Record<string, unknown>) =>
    callRpc<boolean>('whatsapp_media_done', { p_message: messageId, p_media: mediaId, p_patch: set });

  let again: unknown = null;
  for (const f of files) {
    const mediaId = String(f.media_id);
    try {
      if (!r2Configured() || !c.token) {
        await patch(mediaId, { state: 'failed', error: c.token ? 'Files are not set up on this server.' : whatsappError(190) });
        continue;
      }
      const got = await download(c, mediaId);
      if ('gone' in got) {
        await patch(mediaId, { state: 'failed', error: got.gone });
        continue;
      }
      const mime = got.mime || String(f.mime ?? '');
      const path = `${mediaEnv()}/${c.workspace_id}/${c.id}/${messageId}-${mediaId.replace(/\D/g, '')}.${EXT[mime] ?? 'bin'}`;
      await r2PutObject(r2Key(CHAT_FILES, path), got.bytes, safeType(mime));
      // The message was deleted while we saved its file.
      if (!(await patch(mediaId, { state: 'ready', path, size: got.bytes.byteLength, ...(mime ? { mime } : {}) }))) await r2Remove(r2Key(CHAT_FILES, path));
    } catch (e: any) {
      again = e;
      if (job.attempts >= job.max_attempts) await patch(mediaId, { state: 'failed', error: 'This file could not be loaded. Check your phone.' }).catch(() => undefined);
    }
  }
  if (again) throw again;
}

/* ------------------------------- once a day ------------------------------- */

export function checkResult(waba: any, number: any): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const h = number?.health_status;
  const entities: any[] = Array.isArray(h?.entities) ? h.entities : [];
  const bad = entities.find((e) => e?.can_send_message === 'BLOCKED');
  const account = entities.find((e) => e?.entity_type === 'WABA');
  const why = bad?.errors?.[0];
  if (typeof waba?.currency === 'string') out.waCurrency = waba.currency;
  if (typeof waba?.business_verification_status === 'string') out.waVerified = waba.business_verification_status;
  // Same rule as whatsapp-connect: 141006 on the account means no working card.
  if (account) out.waCard = !(account.errors ?? []).some((e: any) => Number(e?.error_code) === 141006);
  if (h?.can_send_message) {
    out.waHealth = {
      state: String(h.can_send_message),
      ...(why ? { why: [why.error_description, why.possible_solution].filter(Boolean).join(' ').slice(0, 300) } : {}),
    };
  }
  // TIER_250, TIER_2K, TIER_UNLIMITED: people this business may write to first in a day (p376).
  const tier = /^TIER_(?:(\d+)(K?)|UNLIMITED)$/.exec(String(number?.whatsapp_business_manager_messaging_limit ?? ''));
  if (tier) out.waLimit = tier[1] ? String(Number(tier[1]) * (tier[2] ? 1000 : 1)) : 'none';
  if (typeof number?.is_on_biz_app === 'boolean') out.waOnPhone = number.is_on_biz_app;
  return out;
}

export async function handleWhatsappCheck(job: Job): Promise<void> {
  const c = await loadNumber(String(job.payload?.channel_id ?? ''));
  if (!c || !['connected', 'inactive'].includes(c.status)) return;
  if (!c.token) return signedOut(c);
  if (job.payload?.templates === true) return readTemplates(c);

  const ask = (more = '') => graph('GET', `${c.external_id}?fields=display_phone_number,verified_name,is_on_biz_app,health_status${more}`, c.token);
  let number = await ask(',whatsapp_business_manager_messaging_limit');
  // 100: Meta does not give one of these. The daily limit is the one we can miss.
  if (number.body?.error && number.code === 100) number = await ask();
  if (whatsappSignedOut(number.code) && number.body?.error) return signedOut(c);
  if (number.status === null || number.status >= 500) throw new Error('Meta did not answer for a number check');
  const waba = String(c.metadata?.wabaId ?? '');
  const account = waba ? await graph('GET', `${waba}?fields=currency,business_verification_status`, c.token) : null;

  if (c.expiresAt && new Date(c.expiresAt).getTime() - Date.now() < RENEW_BEFORE_MS) await renew(c);

  const found = checkResult(account && !account.body?.error ? account.body : null, number.body?.error ? null : number.body);
  // Read again: a chat import may have written its progress meanwhile.
  const fresh = await rest<any[]>(`/rest/v1/connected_channels?id=eq.${c.id}&select=metadata`);
  await restPatch('connected_channels', c.id, {
    metadata: { ...(fresh?.[0]?.metadata ?? {}), ...found },
    ...(number.body?.verified_name ? { display_name: String(number.body.verified_name) } : {}),
    ...(number.body?.display_phone_number ? { handle: String(number.body.display_phone_number) } : {}),
  });
  await readTemplates(c).catch((e: any) => warn(`whatsapp ${c.external_id}: templates not saved (${String(e?.message ?? e).slice(0, 120)})`));
  info(`whatsapp_check ${c.external_id}: ${JSON.stringify(found.waHealth ?? 'no health')}`);
}

/** Our copy of the templates Meta has for this account (p375). */
async function readTemplates(c: Channel): Promise<void> {
  const waba = String(c.metadata?.wabaId ?? '');
  if (!/^\d+$/.test(waba)) return;
  const asked = new Date().toISOString();
  const got = await listTemplates(async (path) => {
    const a = await graph('GET', path, c.token);
    return { ok: a.status === 200 && !a.body?.error, body: a.body ?? {} };
  }, waba);
  if ('error' in got) return warn(`whatsapp ${c.external_id}: templates not read (${got.error?.code ?? '?'})`);
  await callRpc('whatsapp_templates_sync', { p_workspace: c.workspace_id, p_waba: waba, p_rows: got.rows, p_before: asked });
}

/** Logins that end after 60 days are swapped for a new one a month early. */
async function renew(c: Channel): Promise<void> {
  const id = env('WHATSAPP_APP_ID') || env('META_APP_ID');
  const secret = env('WHATSAPP_APP_SECRET') || env('META_APP_SECRET');
  if (!id || !secret) return warn(`whatsapp ${c.external_id}: no app keys, login not renewed`);
  const q = new URLSearchParams({
    grant_type: 'fb_exchange_token', client_id: id, client_secret: secret, set_token_expires_in_60_days: 'true', fb_exchange_token: c.token,
  });
  const a = await graph('GET', `oauth/access_token?${q}`, c.token);
  const token = String(a.body?.access_token ?? '');
  if (!token) return warn(`whatsapp ${c.external_id}: login not renewed (${a.code})`);
  await updateSecret(c.secretId, token);
  await rest(`/rest/v1/channel_tokens?channel_id=eq.${c.id}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ expires_at: new Date(Date.now() + (Number(a.body?.expires_in) || 60 * 24 * 3600) * 1000).toISOString() }),
  });
  info(`whatsapp ${c.external_id}: login renewed`);
}

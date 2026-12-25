/**
 * Threads publish adapter (Wave A). Ports publishThreads from
 * src/utils/metaPublish.ts: container → publish. Single attachment
 * (first wins), 500-char text cap, topic_tag from target options.
 * Media goes by signed Storage URL (Threads fetches it server-side).
 * Threads only pulls JPEG and PNG images — anything else (WebP, HEIC,
 * GIF, AVIF) is transcoded to JPEG first, otherwise Meta rejects the
 * container with "unsupported image format".
 */
import { readSecret, updateSecret, markTargetProgress, rest } from './db';
import { storageSign, storageDownload } from './rest';
import { r2PutObject, r2Remove } from './storage';
import { info, debug } from './logger';
import { tokenState } from './tokenLease';
import sharp from 'sharp';
import { randomUUID } from 'node:crypto';

const THREADS_API = 'https://graph.threads.net';

/** Long-lived Threads tokens are good for 60 days; Meta's own fallback when a
 *  refresh answer omits expires_in. */
const THREADS_TOKEN_LIFE_S = 60 * 24 * 60 * 60;
/** Rotate with runway to spare. The SQL watchdog (p108) picks a channel up at
 *  15 days; this window is deliberately a day wider, so a job the cron calls
 *  due is always due here too. */
const THREADS_REFRESH_GRACE_MS = 16 * 24 * 60 * 60 * 1000;
/** Meta refuses to rotate a token younger than 24 hours, so a refusal means at
 *  least ~59 of the 60 days remain — the conservative expiry to stamp. */
const THREADS_TOKEN_FLOOR_MS = 59 * 24 * 60 * 60 * 1000;

interface Bundle {
  target: {
    id: string;
    provider: string;
    caption: string | null;
    options: any;
    status: string;
    remote_id?: string | null;
    remote_url?: string | null;
  };
  post: { id: string; title: string; body: string };
  media: { storage_path: string; kind: string; mime_type: string | null; position: number }[];
  channel: { id: string; external_id: string; instance_url: string | null; metadata: any };
  secrets: { access_secret_id: string | null; refresh_secret_id: string | null; expires_at: string | null };
}

function gerr(j: any, fallback: string, step: string): string {
  const e = j?.error;
  const m = typeof e?.message === 'string' && e.message ? e.message : fallback;
  const sub = e?.error_subcode ? ` subcode ${e.error_subcode}` : '';
  const code = e?.code ? ` (code ${e.code}${sub})` : sub;
  return `[${step}] ${m}${code}`;
}

const cap = (t: string, max: number): string => (t.length > max ? t.slice(0, max - 1) + '…' : t);

/** Threads pulls only JPEG/PNG. Anything else is transcoded to JPEG and
 *  parked under post-media/converted/ (the signed URL outlives the publish;
 *  the scratch object is removed best-effort once the container finishes). */
async function threadsImageUrl(m: { storage_path: string; mime_type: string | null }): Promise<{ url: string; scratchKey?: string }> {
  const mime = (m.mime_type ?? '').toLowerCase();
  const ext = m.storage_path.toLowerCase().split('?')[0].split('.').pop() ?? '';
  const ok =
    mime === 'image/jpeg' || mime === 'image/png' ||
    (!mime && (ext === 'jpg' || ext === 'jpeg' || ext === 'png'));
  if (ok) return { url: await storageSign('post-media', m.storage_path, 3600) };
  // Pull the bytes through the backend abstraction (R2 first, Supabase
  // Storage fallback), re-encode, park, sign.
  const signed = await storageSign('post-media', m.storage_path, 600);
  const buf = await storageDownload(signed);
  const jpg = await sharp(buf).rotate().flatten({ background: '#ffffff' }).jpeg({ quality: 90 }).toBuffer();
  const key = `converted/${randomUUID()}.jpg`;
  await r2PutObject(key, jpg, 'image/jpeg');
  info(`threads: transcoded ${m.storage_path} (${mime || ext || 'unknown'}) to JPEG for publish`);
  return { url: await storageSign('post-media', key, 3600), scratchKey: key };
}

interface OnePost {
  threadsId: string;
  token: string;
  text: string;
  mediaUrl?: string;
  kind: 'TEXT' | 'IMAGE' | 'VIDEO';
  topicTag?: string;
  replyToId?: string;
  /** Replies and other user-facing sends: publish immediately instead of
   *  waiting for a FINISHED poll cycle. Text containers are ready on
   *  creation, so the poll only exists for media and for the rare
   *  "still cooking" answer. */
  fast?: boolean;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** No Threads call may hang a worker slot; the job ceiling is 120s and one
 *  stalled socket used to eat all of it. */
const HTTP_TIMEOUT_MS = 20_000;
const signal = (): AbortSignal => AbortSignal.timeout(HTTP_TIMEOUT_MS);

function codeHint(j: any): string {
  if (j?.error?.code === 10) {
    return ' Threads reports the app lacks permission for this action (code 10) — disconnect and reconnect Threads in Connect so the reply permission is granted.';
  }
  return '';
}

/** Poll the container until FINISHED. Always bounded: a 100/33 read is a
 *  known Meta-side glitch on fresh objects and used to loop forever. */
async function waitFinished(creationId: string, tok: string, budgetMs: number): Promise<void> {
  const start = Date.now();
  let last = '';
  while (Date.now() - start < budgetMs) {
    await sleep(1000);
    const s = await fetch(
      `${THREADS_API}/v1.0/${encodeURIComponent(creationId)}?fields=status&access_token=${tok}`,
      { signal: signal() },
    );
    const sj: any = await s.json().catch(() => ({}));
    const status = String(sj?.status ?? '').toUpperCase();
    last = status;
    if (status === 'FINISHED') return;
    if (status === 'ERROR') {
      throw new Error(gerr(sj, 'Threads container processing failed', `status:${creationId}`));
    }
  }
  throw new Error(`Threads container not ready after ${Math.round(budgetMs / 1000)}s (${last || 'unknown'}), retry shortly.`);
}

interface PublishTry {
  id?: string;
  err?: string;
  code?: number;
  subcode?: number;
}

async function containerStatus(creationId: string, tok: string): Promise<string> {
  try {
    const r = await fetch(
      `${THREADS_API}/v1.0/${encodeURIComponent(creationId)}?fields=status&access_token=${tok}`,
      { signal: signal() },
    );
    return String(((await r.json()) as any)?.status ?? '').toUpperCase();
  } catch {
    return '';
  }
}

/** The id of the post that just went out, when the publish answer was lost. */
async function justPublished(a: OnePost, tok: string): Promise<string | null> {
  try {
    const edge = a.replyToId ? 'replies' : 'threads';
    const r = await fetch(
      `${THREADS_API}/v1.0/${a.threadsId}/${edge}?fields=id,text,timestamp&limit=5&access_token=${tok}`,
      { signal: signal() },
    );
    const rows = (((await r.json()) as any)?.data ?? []) as { id: string; text?: string; timestamp?: string }[];
    const hit = rows.find(
      (x) => (x.text ?? '').trim() === a.text.trim() && Date.now() - Date.parse(x.timestamp ?? '') < 5 * 60_000,
    );
    return hit ? String(hit.id) : null;
  } catch {
    return null;
  }
}

/** threads_publish. The 100/33 transient can hit the POST on a fresh
 *  container; one bounded retry before giving up. */
async function publishContainer(
  a: OnePost,
  creationId: string,
  tok: string,
): Promise<PublishTry> {
  let pj: any = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const p = await fetch(
      `${THREADS_API}/v1.0/${a.threadsId}/threads_publish?creation_id=${encodeURIComponent(creationId)}&access_token=${tok}`,
      { method: 'POST', headers: { Authorization: `Bearer ${a.token}` }, signal: signal() },
    );
    pj = await p.json().catch(() => ({}));
    if (p.status === 401) throw new Error('Threads session expired, reconnect this account.');
    if (pj?.error?.code === 100 && pj?.error?.error_subcode === 33 && attempt === 0) {
      await sleep(5000);
      continue;
    }
    // "An unknown error has occurred" (code 1/2) is a Meta hiccup. The post may
    // or may not be out, so ask the container before trying again.
    if (!pj?.id && (pj?.error?.code === 1 || pj?.error?.code === 2) && attempt < 2) {
      await sleep(4000 * (attempt + 1));
      const status = await containerStatus(creationId, tok);
      if (status === 'PUBLISHED') return { id: (await justPublished(a, tok)) ?? creationId };
      if (status === 'FINISHED') continue;
    }
    break;
  }
  if (pj?.id) return { id: String(pj.id) };
  return {
    err: gerr(pj, 'Threads publish failed', `publish:${creationId}`),
    code: pj?.error?.code,
    subcode: pj?.error?.error_subcode,
  };
}

/** Container → publish. Returns the created post id.
 *
 *  Slow mode (media, threads): wait for FINISHED, then publish.
 *  Fast mode (text replies): publish straight away — text containers are
 *  FINISHED on creation — and only poll when Meta answers code 24 / subcode
 *  4279009 ("container still processing"). */
export async function publishOne(a: OnePost): Promise<string> {
  const tok = encodeURIComponent(a.token);
  const params =
    `media_type=${a.kind}&text=${encodeURIComponent(a.text)}` +
    (a.kind === 'IMAGE' && a.mediaUrl ? `&image_url=${encodeURIComponent(a.mediaUrl)}` : '') +
    (a.kind === 'VIDEO' && a.mediaUrl ? `&video_url=${encodeURIComponent(a.mediaUrl)}` : '') +
    (a.topicTag ? `&topic_tag=${encodeURIComponent(a.topicTag)}` : '') +
    (a.replyToId ? `&reply_to_id=${encodeURIComponent(a.replyToId)}` : '') +
    `&access_token=${tok}`;

  // Container creation. Meta intermittently answers code 100 subcode 33
  // ("object does not exist / missing permissions") for perfectly healthy
  // accounts — their own forum confirms the same call succeeds on retry, the
  // persistent case is a stale connection and the fix is a reconnect.
  let cj: any = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const c = await fetch(`${THREADS_API}/v1.0/${a.threadsId}/threads?${params}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${a.token}` },
      signal: signal(),
    });
    cj = await c.json().catch(() => ({}));
    if (c.status === 401) throw new Error('Threads session expired, reconnect this account.');
    if (cj?.error?.code === 100 && cj?.error?.error_subcode === 33 && attempt < 2) {
      await sleep(attempt === 0 ? 5000 : 15000);
      continue;
    }
    break;
  }
  if (cj?.error || !cj?.id) {
    const raw = gerr(cj, 'Threads container failed', 'container');
    if (cj?.error?.code === 100 && cj?.error?.error_subcode === 33) {
      throw new Error(
        'Threads refused this account (code 100 subcode 33): Meta no longer accepts the saved login for it. Reconnect Threads in Connect (sign in again with this account) and retry. ' +
          raw,
      );
    }
    throw new Error(raw + codeHint(cj));
  }
  const creationId = String(cj.id);

  if (a.fast) {
    const first = await publishContainer(a, creationId, tok);
    if (first.id) return first.id;
    // 24 / 4279009 = the container is genuinely still processing; wait it
    // out briefly, then one last publish. Everything else is a real error.
    const cooking = first.code === 24 || first.subcode === 4279009;
    if (!cooking) throw new Error((first.err ?? 'Threads publish failed') + codeHint({ error: { code: first.code } }));
    await waitFinished(creationId, tok, 20_000);
    const second = await publishContainer(a, creationId, tok);
    if (second.id) return second.id;
    throw new Error((second.err ?? 'Threads publish failed') + codeHint({ error: { code: second.code } }));
  }

  // Media needs Meta to pull the bytes, so the container must reach FINISHED.
  await waitFinished(creationId, tok, 90_000);
  const pub = await publishContainer(a, creationId, tok);
  if (pub.id) return pub.id;
  throw new Error((pub.err ?? 'Threads publish failed') + codeHint({ error: { code: pub.code } }));
}

/** Stamp channel_tokens.expires_at for this channel (PostgREST has no id to
 *  filter on here — channel_tokens is keyed by channel_id). */
async function patchExpiry(channelId: string, expiresAt: Date): Promise<void> {
  await rest(
    `/rest/v1/channel_tokens?channel_id=eq.${encodeURIComponent(channelId)}`,
    {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ expires_at: expiresAt.toISOString(), updated_at: new Date().toISOString() }),
    },
  );
}

/** When a refresh is refused but the token still reads /me, we know it is
 *  alive but not how long it has left (Meta answers too-young tokens this way
 *  too). Stamp an expiry just past the worker's 16-day grace so the next
 *  attempt comes in about a day, when the 24-hour floor has certainly passed. */
const THREADS_RETRY_SOON_MS = 17 * 24 * 60 * 60 * 1000;

const THREADS_DEAD_MSG = 'Threads session expired, reconnect this account.';

/** The token answers /me. A refused refresh alone never proves a dead login. */
async function tokenAlive(token: string): Promise<boolean> {
  try {
    const r = await fetch(`${THREADS_API}/v1.0/me?fields=id`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: signal(),
    });
    const j: any = await r.json().catch(() => ({}));
    return r.ok && typeof j?.id === 'string' && j.id.length > 0;
  } catch {
    // Network trouble is not a verdict on the login: treat as alive, the
    // caller then keeps the token and the next pass tries again.
    return true;
  }
}

/** The token row as it is now. A re-import (the phone re-sends its copy every
 *  time Connect opens, the web on every reconnect) replaces the Vault secret,
 *  so the id a job loaded a moment ago can already be gone. */
async function currentSecret(channelId: string, loadedId: string): Promise<{ id: string; token: string } | null> {
  const row = await tokenState(channelId);
  const id = row?.access_token_secret_id ?? loadedId;
  const token = id ? await readSecret(id).catch(() => null) : null;
  return id && token ? { id, token } : null;
}

/**
 * Valid long-lived Threads token, rotated in place when it is near death.
 *
 * Threads tokens last 60 days and Meta extends them in place:
 *   GET /refresh_access_token?grant_type=th_refresh_token&access_token=…
 * It wants no app secret — the only provider here that doesn't — and answers
 * with the same token and a fresh expiry, so there is no new pair to store.
 *
 * Meta refuses to rotate a token younger than 24 hours. That is not a failure:
 * it proves the token is live, and it bounds the remaining life at ~59 days,
 * which is stamped so the watchdog stops probing every 15 minutes.
 *
 * Auth-dead needs proof: a missing secret only counts after the token row was
 * re-read (a re-import may have swapped it), and a 401 / code 190 from the
 * refresh endpoint only counts when the token also fails /me. Marking a live
 * channel expired made users reconnect Threads over and over.
 */
export async function ensureToken(b: Bundle, force = false): Promise<string> {
  if (!b.secrets.access_secret_id) {
    throw new Error('Threads token missing, reconnect this account.');
  }
  let secretId = b.secrets.access_secret_id;
  let expiresAt = b.secrets.expires_at;
  let current = await readSecret(secretId).catch(() => null);
  if (!current) {
    const fresh = await currentSecret(b.channel.id, secretId);
    if (!fresh) throw new Error(THREADS_DEAD_MSG);
    if (fresh.id !== secretId) {
      const row = await tokenState(b.channel.id);
      expiresAt = row?.expires_at ?? null;
    }
    secretId = fresh.id;
    current = fresh.token;
  }
  const nearExpiry = !expiresAt || Date.parse(expiresAt) <= Date.now() + THREADS_REFRESH_GRACE_MS;
  if (!force && !nearExpiry) return current;

  const url =
    `${THREADS_API}/refresh_access_token?grant_type=th_refresh_token` +
    `&access_token=${encodeURIComponent(current)}`;
  const r = await fetch(url, { signal: signal() });
  const j: any = await r.json().catch(() => ({}));
  if (j?.access_token) {
    const token = String(j.access_token);
    if (token !== current) await updateSecret(secretId, token);
    const expiresIn = Number(j.expires_in) > 0 ? Number(j.expires_in) : THREADS_TOKEN_LIFE_S;
    await patchExpiry(b.channel.id, new Date(Date.now() + expiresIn * 1000));
    info(
      `threads: extended long-lived token for ${b.channel.external_id}, ${Math.round(expiresIn / 86400)} days left`,
    );
    return token;
  }
  const msg = String(j?.error?.message ?? '');
  if (/24 hours|too (young|early)|not.*(due|refreshable|need)/i.test(msg)) {
    await patchExpiry(b.channel.id, new Date(Date.now() + THREADS_TOKEN_FLOOR_MS));
    info(`threads: token for ${b.channel.external_id} is not due for an extension yet, keeping it`);
    return current;
  }
  if (r.status === 401 || j?.error?.code === 190) {
    // A re-import may have replaced the token while this call was in flight.
    const fresh = await currentSecret(b.channel.id, secretId);
    if (fresh && fresh.token !== current && (await tokenAlive(fresh.token))) {
      info(`threads: token for ${b.channel.external_id} was replaced mid-refresh, using the new one`);
      return fresh.token;
    }
    if (await tokenAlive(current)) {
      await patchExpiry(b.channel.id, new Date(Date.now() + THREADS_RETRY_SOON_MS));
      info(
        `threads: refresh refused for ${b.channel.external_id} (${msg.slice(0, 80) || r.status}) but the token reads /me, keeping it`,
      );
      return current;
    }
    throw new Error(THREADS_DEAD_MSG);
  }
  throw new Error(gerr(j, 'Threads token refresh failed', 'refresh'));
}

/** Channels connected before the fix saved the exchange's numeric user_id,
 *  which JSON.parse rounds once it exceeds 2^53 (newer accounts), so every
 *  container POST answered code 100 subcode 33 and reconnecting re-saved the
 *  same wrong id. For an id in that range, ask /me (string id) and repair the
 *  row. Ids within the safe range are exact and skip the extra call. */
async function exactThreadsId(b: Bundle, saved: string, token: string): Promise<string> {
  if (!/^\d+$/.test(saved) || Number(saved) <= Number.MAX_SAFE_INTEGER) return saved;
  try {
    const r = await fetch(`${THREADS_API}/v1.0/me?fields=id`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: signal(),
    });
    const j: any = await r.json().catch(() => ({}));
    const real = typeof j?.id === 'string' ? j.id : '';
    if (!real || real === saved) return saved;
    info(`threads: channel ${b.channel.id} had rounded id ${saved}, repaired to ${real}`);
    await rest(`/rest/v1/connected_channels?id=eq.${encodeURIComponent(b.channel.id)}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ external_id: real, updated_at: new Date().toISOString() }),
    }).catch((e) => debug(`threads: id repair write failed: ${String(e)}`));
    return real;
  } catch (e) {
    debug(`threads: /me id check failed: ${String(e)}`);
    return saved;
  }
}

/** Threads carousel (2–20 images/videos): child containers, CAROUSEL parent,
 *  then publish. Text/topic ride on the parent. */
async function publishCarousel(args: {
  threadsId: string;
  token: string;
  text: string;
  items: { kind: 'IMAGE' | 'VIDEO'; url: string }[];
  topicTag?: string;
  replyToId?: string;
}): Promise<string> {
  const tok = encodeURIComponent(args.token);
  const children: string[] = [];
  for (const m of args.items.slice(0, 20)) {
    const params =
      `media_type=${m.kind}&is_carousel_item=true` +
      (m.kind === 'IMAGE' ? `&image_url=${encodeURIComponent(m.url)}` : `&video_url=${encodeURIComponent(m.url)}`) +
      `&access_token=${tok}`;
    const c = await fetch(`${THREADS_API}/v1.0/${args.threadsId}/threads?${params}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${args.token}` },
      signal: signal(),
    });
    const cj: any = await c.json().catch(() => ({}));
    if (c.status === 401) throw new Error('Threads session expired, reconnect this account.');
    if (cj?.error || !cj?.id) throw new Error(gerr(cj, 'Threads carousel item failed', 'carousel-item') + codeHint(cj));
    children.push(String(cj.id));
  }
  await Promise.all(children.map((id) => waitFinished(id, tok, 90_000)));
  const params =
    `media_type=CAROUSEL&children=${children.map(encodeURIComponent).join(',')}` +
    `&text=${encodeURIComponent(args.text)}` +
    (args.topicTag ? `&topic_tag=${encodeURIComponent(args.topicTag)}` : '') +
    (args.replyToId ? `&reply_to_id=${encodeURIComponent(args.replyToId)}` : '') +
    `&access_token=${tok}`;
  const c = await fetch(`${THREADS_API}/v1.0/${args.threadsId}/threads?${params}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${args.token}` },
    signal: signal(),
  });
  const cj: any = await c.json().catch(() => ({}));
  if (cj?.error || !cj?.id) throw new Error(gerr(cj, 'Threads carousel failed', 'carousel') + codeHint(cj));
  const parentId = String(cj.id);
  await waitFinished(parentId, tok, 90_000);
  const pub = await publishContainer(
    { threadsId: args.threadsId, token: args.token, text: args.text, kind: 'TEXT' },
    parentId,
    tok,
  );
  if (pub.id) return pub.id;
  throw new Error((pub.err ?? 'Threads publish failed') + codeHint({ error: { code: pub.code } }));
}

export async function publishThreadsTarget(bundle: Bundle): Promise<{ remoteId: string; remoteUrl: string }> {
  const b = bundle as Bundle;
  const savedId = b.channel.external_id;
  if (!savedId) throw new Error('Threads channel missing user ID, reconnect this account.');
  if (!b.secrets.access_secret_id) throw new Error('Threads token missing, reconnect this account.');
  // Extends the long-lived token in place when it is near death; publishes on
  // day 59 are the ones that used to fail with a bare 401.
  const token = await ensureToken(b);
  const threadsId = await exactThreadsId(b, savedId, token);

  const text = (b.target.caption ?? b.post.body ?? '').trim();
  const media = (b.media ?? [])
    .filter((m) => m.kind === 'image' || m.kind === 'video')
    .sort((a, z) => a.position - z.position);
  const first = media[0];
  const kind = !first ? 'TEXT' : first.kind === 'video' ? 'VIDEO' : 'IMAGE';
  let mediaUrl = '';
  const scratchKeys: string[] = [];
  /** Two or more attachments is a Threads carousel. */
  let carousel: { kind: 'IMAGE' | 'VIDEO'; url: string }[] | null = null;
  if (media.length >= 2) {
    carousel = [];
    for (const m of media.slice(0, 20)) {
      if (m.kind === 'video') {
        carousel.push({ kind: 'VIDEO', url: await storageSign('post-media', m.storage_path, 3600) });
      } else {
        const img = await threadsImageUrl(m);
        carousel.push({ kind: 'IMAGE', url: img.url });
        if (img.scratchKey) scratchKeys.push(img.scratchKey);
      }
    }
  } else if (first && kind === 'IMAGE') {
    // Threads only pulls JPEG/PNG; transcode anything else up front.
    const img = await threadsImageUrl(first);
    mediaUrl = img.url;
    if (img.scratchKey) scratchKeys.push(img.scratchKey);
  } else if (first) {
    // Threads pulls the video file itself, signed URL works (bearer URL, 1h).
    mediaUrl = await storageSign('post-media', first.storage_path, 3600);
  }
  const tag = String(b.target.options?.threadsTopic ?? '')
    .replace(/^[#\s]+/, '')
    .replace(/[.&]/g, '')
    .trim()
    .slice(0, 50);

  // Manual/auto thread segments from the app. Head carries media + topic tag;
  // replies are text-only and chain via reply_to_id.
  const segments = ((b.target.options?.thread as string[] | undefined) ?? [])
    .map((s) => (s ?? '').trim())
    .filter(Boolean);

  // Resume: a previous attempt already created the head post and recorded its
  // id. Re-publishing would duplicate the thread, so continue from there (or
  // settle a single-post target that is in fact complete).
  const progressUrl = (id: string): string => `https://www.threads.net/post/${id}`;
  const resumeId = String(b.target.remote_id ?? '').trim();
  if (resumeId) {
    if (segments.length <= 1) {
      info(`threads target ${b.target.id}: already published ${resumeId}, settling`);
      return { remoteId: resumeId, remoteUrl: progressUrl(resumeId) };
    }
    info(`threads target ${b.target.id}: resuming THREAD ${segments.length} from ${resumeId}`);
    let parent = resumeId;
    for (let i = 1; i < segments.length; i++) {
      parent = await publishOne({
        threadsId,
        token,
        text: cap(segments[i], 500),
        kind: 'TEXT',
        replyToId: parent,
      });
    }
    return { remoteId: resumeId, remoteUrl: progressUrl(resumeId) };
  }

  let remoteId = '';
  if (segments.length > 1) {
    info(`threads target ${b.target.id}: THREAD ${segments.length}${carousel ? ` (carousel ${carousel.length})` : ''}`);
    let parent: string | undefined;
    for (let i = 0; i < segments.length; i++) {
      const head = i === 0;
      const id = head && carousel
        ? await publishCarousel({
            threadsId,
            token,
            text: cap(segments[0], 500),
            items: carousel,
            topicTag: tag || undefined,
          })
        : await publishOne({
            threadsId,
            token,
            text: cap(segments[i], 500),
            mediaUrl: head ? mediaUrl : undefined,
            kind: head ? kind : 'TEXT',
            topicTag: head ? tag || undefined : undefined,
            replyToId: parent,
          });
      if (head) {
        remoteId = id;
        // Record the head immediately so a mid-thread failure resumes here.
        await markTargetProgress(b.target.id, id, progressUrl(id)).catch((e) =>
          debug(`threads target ${b.target.id}: progress write failed: ${String(e)}`),
        );
      }
      parent = id;
    }
  } else {
    info(`threads target ${b.target.id}: ${carousel ? `CAROUSEL ${carousel.length}` : kind}${tag ? ` #${tag}` : ''}`);
    remoteId = carousel
      ? await publishCarousel({
          threadsId,
          token,
          text: cap(text, 500),
          items: carousel,
          topicTag: tag || undefined,
        })
      : await publishOne({
          threadsId,
          token,
          text: cap(text, 500),
          mediaUrl,
          kind,
          topicTag: tag || undefined,
        });
    await markTargetProgress(b.target.id, remoteId, progressUrl(remoteId)).catch((e) =>
      debug(`threads target ${b.target.id}: progress write failed: ${String(e)}`),
    );
  }
  // The container reached FINISHED inside publish, meaning Meta has pulled the
  // image bytes; the transcoded scratch copies can go.
  for (const k of scratchKeys) await r2Remove(k).catch((e) => debug(`threads scratch cleanup: ${String(e)}`));
  return { remoteId, remoteUrl: progressUrl(remoteId) };
}

import { readSecret } from './db';
import { storageDownload, storageSign } from './rest';
import { info } from './logger';
import { planMentions, resolveDiscordUserId, type FetchLike } from './mentions';
import { tagResultOf, tagsOf, withMentionText, type TagResult } from './tags';

/**
 * Discord publisher (bot token, https://discord.com/api/v10).
 *
 * Verified against the official docs (message resource):
 * - POST /channels/{id}/messages, auth `Bot <token>`
 * - Thread ids post exactly like channel ids, no special-casing needed.
 * - content caps at 2000 chars (backend validates, no silent truncation)
 * - file uploads via multipart files[n] (25 MB safe cap; boosted guilds
 *   allow more and the API error surfaces if we ever exceed it)
 * - links auto-embed on Discord's side, no embed payload needed
 *
 * The bot token is long-lived (no refresh endpoint): plain vault read.
 */

const API = 'https://discord.com/api/v10';
const CONTENT_MAX = 2000;
const MAX_FILES = 10;
/** Discord goes by the file name: a GIF called .jpg does not move. */
const EXT: Record<string, string> = {
  'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'video/quicktime': 'mov', 'video/webm': 'webm',
};

interface Bundle {
  target: { id: string; provider: string; caption: string | null; options: Record<string, unknown> | null; status: string };
  post: { id: string; title: string; body: string };
  media: { storage_path: string; kind: string; mime_type: string | null; position: number }[];
  channel: { id: string; external_id: string; instance_url: string | null; metadata: Record<string, unknown> | null };
  secrets: { access_secret_id: string | null; refresh_secret_id: string | null; expires_at: string | null };
}

interface DiscordMessage {
  id: string;
  channel_id: string;
  guild_id?: string;
}

async function callDiscord<T>(token: string, path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { Authorization: `Bot ${token}`, ...(init?.headers ?? {}) },
  });
  if (res.status === 429) {
    const retry = Number(res.headers.get('retry-after') ?? res.headers.get('x-ratelimit-reset-after') ?? '5');
    throw new Error(`Discord rate-limited this channel, retry in ${Math.ceil(retry)}s.`);
  }
  const json = (await res.json().catch(() => null)) as (T & { message?: string; code?: number }) | null;
  if (!res.ok || !json) {
    const detail =
      typeof json?.message === 'string' && json.message ? json.message : `HTTP ${res.status}`;
    throw new Error(`Discord refused the post: ${detail}`);
  }
  return json;
}

/** discord.com/channels/{guild}/{channel}/{message}, guild from connect-time metadata. */
function postUrl(b: Bundle, channelId: string, messageId: string): string {
  const guild = b.channel.metadata?.guildId;
  return typeof guild === 'string' && guild
    ? `https://discord.com/channels/${guild}/${channelId}/${messageId}`
    : `https://discord.com/channels/${channelId}/${messageId}`;
}

export async function publishDiscordTarget(bundle: Bundle): Promise<{ remoteId: string; remoteUrl: string; tagResult?: TagResult }> {
  let b = bundle;
  const channelId = String(b.channel.external_id ?? '').trim();
  if (!channelId) throw new Error('Discord destination is missing, reconnect the channel in Connect.');
  if (!b.secrets.access_secret_id) {
    throw new Error('Discord bot token is missing, reconnect the channel in Connect.');
  }
  const token = await readSecret(b.secrets.access_secret_id);
  if (!token) {
    throw new Error('Discord bot token is missing, reconnect the channel in Connect.');
  }

  // Tagged people as `<@id>`: ids pass through, names are looked up among
  // the server's members. Only these users may be pinged; @everyone and
  // roles written in the text stay inert as before.
  let tagResult: TagResult | undefined;
  const pingUsers: string[] = [];
  const tags = tagsOf(b);
  if (tags.length) {
    const plan = planMentions('discord', tags);
    const guildId = typeof b.channel.metadata?.guildId === 'string' ? b.channel.metadata.guildId : null;
    const rendered: Record<string, string> = {};
    for (const t of plan.tags) {
      if (t.kind !== 'link') continue;
      const id = await resolveDiscordUserId(t.handle, token, guildId, fetch as unknown as FetchLike, API);
      if (!id) continue;
      rendered[t.handle.toLowerCase()] = `<@${id}>`;
      pingUsers.push(id);
    }
    // Names Discord cannot find stay plain `@name` text, never a broken <@...>.
    for (const t of plan.tags) {
      if (t.kind === 'link' && !rendered[t.handle.toLowerCase()]) t.text = `@${t.handle}`;
    }
    b = withMentionText(b, plan, rendered);
    tagResult = tagResultOf(plan, new Set(Object.keys(rendered)));
  }
  const allowedMentions = { parse: [] as string[], ...(pingUsers.length ? { users: pingUsers.slice(0, 100) } : {}) };

  const text = (b.target.caption ?? b.post.body ?? '').trim();
  if (text.length > CONTENT_MAX) {
    throw new Error(
      `Discord messages cap at ${CONTENT_MAX} characters (this one is ${text.length}), shorten the text.`,
    );
  }

  const media = [...(b.media ?? [])]
    .filter((m) => m.kind === 'image' || m.kind === 'video')
    .sort((a, z) => a.position - z.position)
    .slice(0, MAX_FILES);

  // ---- text only ----
  if (media.length === 0) {
    if (!text) throw new Error('Discord needs text or a file, this post has neither.');
    const msg = await callDiscord<DiscordMessage>(token, `/channels/${channelId}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: text, allowed_mentions: allowedMentions }),
    });
    info('discord message sent', { target: b.target.id, message: msg.id });
    return { remoteId: msg.id, remoteUrl: postUrl(b, msg.channel_id, msg.id), tagResult };
  }

  // ---- files (multipart files[n]) ----
  const form = new FormData();
  const payload: Record<string, unknown> = { allowed_mentions: allowedMentions };
  if (text) payload.content = text;
  form.append('payload_json', JSON.stringify(payload));
  for (let i = 0; i < media.length; i++) {
    const m = media[i];
    const bytes = await storageDownload(await storageSign('post-media', m.storage_path), 25 * 1024 * 1024);
    const mime = m.mime_type ?? (m.kind === 'video' ? 'video/mp4' : 'image/jpeg');
    const ext = EXT[mime] ?? (m.kind === 'video' ? 'mp4' : 'jpg');
    form.append(`files[${i}]`, new Blob([new Uint8Array(bytes)], { type: mime }), `sosial-${i}.${ext}`);
  }
  const msg = await callDiscord<DiscordMessage>(token, `/channels/${channelId}/messages`, {
    method: 'POST',
    body: form,
  });
  info('discord files sent', { target: b.target.id, message: msg.id, count: media.length });
  return { remoteId: msg.id, remoteUrl: postUrl(b, msg.channel_id, msg.id), tagResult };
}

/** Connect-time helpers (used by the edge function, same verified surface). */
export async function discordMe(token: string): Promise<{ id: string; username: string }> {
  const me = await callDiscord<{ id: string; username: string }>(token, '/users/@me', { method: 'GET' });
  return { id: me.id, username: me.username };
}

export async function discordGuilds(token: string): Promise<{ id: string; name: string }[]> {
  const guilds = await callDiscord<{ id: string; name: string }[]>(token, '/users/@me/guilds', { method: 'GET' });
  return (guilds ?? []).map((g) => ({ id: g.id, name: g.name }));
}

export async function discordTextChannels(
  token: string,
  guildId: string,
): Promise<{ id: string; name: string; type: number }[]> {
  const channels = await callDiscord<{ id: string; name: string; type: number }[]>(
    token,
    `/guilds/${guildId}/channels`,
    { method: 'GET' },
  );
  // Guild text (0) + announcement (5) channels only, no voice, stages, or categories.
  return (channels ?? [])
    .filter((c) => c.type === 0 || c.type === 5)
    .map((c) => ({ id: c.id, name: c.name, type: c.type }));
}

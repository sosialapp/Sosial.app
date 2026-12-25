/**
 * Remote post deletion: "delete in Sosial really deletes on the network".
 *
 * deleteOnNetwork() is the one place that knows each platform's delete call.
 * Two jobs use it:
 *  - 'delete_post_target' { channel_id, remote_id, channel_post_id }: the user
 *    deleted a Sosial post from the networks too (p333), so its sent copies go.
 *  - 'delete_channel_post' { channel_post_id }: the Posts view (p248) deletes
 *    any of the latest posts, made in Sosial or not.
 *
 * What each network allows:
 *  - deleted: facebook, instagram, threads, x, youtube, bluesky, mastodon,
 *    linkedin, pinterest, gmb, telegram, discord, vk, ghost, hashnode
 *  - trashed: wordpress (moved to the site's trash, restorable there)
 *  - unpublished: devto (Dev.to has no delete API; the article goes back to draft)
 *  - unsupported: tiktok (no delete API, only the TikTok app can delete)
 * Already gone counts as success, so a retry never fails on its own success.
 */
import { rest } from './db';
import type { Job } from './db';
import type { ChannelRow, TokenRow } from './avatars';
import { accessToken, blueskySession, bskyApi, getChannel } from './stats';
import { liFetch } from './liVersion';
import { pinContentApi, pinContentToken } from './pinterest';
import { ghostJwt } from './ghost';
import { warn, info, debug } from './logger';

const FB_GRAPH = 'https://graph.facebook.com/v27.0';
const IG_GRAPH = 'https://graph.instagram.com/v27.0';
const THREADS_API = 'https://graph.threads.net/v1.0';
const X_API = 'https://api.x.com/2';
const YT_API = 'https://www.googleapis.com/youtube/v3';
const LI_API = 'https://api.linkedin.com';
const GMB_API = 'https://mybusiness.googleapis.com/v4';
const TG_API = 'https://api.telegram.org';
const DISCORD_API = 'https://discord.com/api/v10';
const VK_API = 'https://api.vk.com/method';
const HASHNODE_API = 'https://gql.hashnode.com';
const DEVTO_API = 'https://dev.to/api';

export type DeleteOutcome = 'deleted' | 'trashed' | 'unpublished';

/** The network has no way for an app to delete; retrying never helps. */
export class DeleteUnsupported extends Error {}

/** Where the user can delete it themselves, for the unsupported case. */
export const IN_APP_ONLY: Record<string, string> = {
  tiktok: 'TikTok does not let apps delete videos. Open the video in the TikTok app and delete it there.',
  tiktok_business: 'TikTok does not let apps delete videos. Open the video in the TikTok app and delete it there.',
};

/** Instagram only lets apps delete posts on accounts connected through a
 *  Facebook Page (EAA… tokens). Instagram-login tokens (IG…) never can. */
export const IG_DELETE_IN_APP =
  'Instagram does not let apps delete posts on accounts connected with an Instagram login. Open the post and delete it in the Instagram app.';
export function igLoginToken(token: string): boolean {
  return /^IG/.test(token.trim());
}

/** Providers deleteOnNetwork() handles (the UI asks the same list). */
export const DELETE_PROVIDERS = new Set([
  'facebook', 'instagram', 'threads', 'x', 'youtube', 'bluesky', 'mastodon', 'linkedin', 'pinterest',
  'gmb', 'telegram', 'discord', 'vk', 'wordpress', 'ghost', 'devto', 'hashnode',
]);

function errText(j: any): string {
  const m =
    j?.error?.message ?? j?.error?.error_msg ?? j?.error_description ?? j?.errors?.[0]?.message ??
    j?.description ?? j?.message ?? j?.error;
  return typeof m === 'string' && m ? m : 'the platform refused the delete';
}

const GONE_TEXT = /does not exist|has been deleted|already deleted|not found|unknown message|message to delete not found|cannot be found/i;
/** Meta's "Unsupported delete request. Object … does not exist, cannot be
 *  loaded due to missing permissions, or does not support this operation"
 *  means NOT deleted, though it contains "does not exist". */
const NOT_ALLOWED = /unsupported delete request|does not support this operation|missing permission/i;

/** The answer says the post is already gone (and not that the delete was refused). */
export function isGone(message: string): boolean {
  return GONE_TEXT.test(message) && !NOT_ALLOWED.test(message);
}
const GONE = { test: isGone };

/** Treat 404 and "already gone" answers as success. */
async function check(r: Response, label: string): Promise<void> {
  if (r.ok || r.status === 404 || r.status === 410) return;
  const j: any = await r.json().catch(() => ({}));
  if (GONE.test(errText(j))) return;
  throw new Error(`${label} refused the delete: ${errText(j)}`);
}

function instanceBase(c: ChannelRow): string {
  const raw = String(c.instance_url || c.metadata?.instance || '').trim().replace(/\/+$/, '');
  if (!raw) throw new Error('Mastodon instance missing, reconnect the channel.');
  return /^https?:\/\//.test(raw) ? raw : `https://${raw}`;
}

function siteBase(c: ChannelRow): string {
  const b = String(c.instance_url ?? '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(b)) throw new Error('Site URL missing, reconnect the channel.');
  return b;
}

/** True while Instagram still serves the media (on either Graph host). */
async function igStillLive(id: string, tok: string): Promise<boolean> {
  for (const base of [IG_GRAPH, FB_GRAPH]) {
    try {
      const r = await fetch(`${base}/${encodeURIComponent(id)}?fields=id&access_token=${encodeURIComponent(tok)}`, {
        signal: AbortSignal.timeout(8000),
      });
      const j: any = await r.json().catch(() => ({}));
      if (r.ok && j?.id) return true;
    } catch {
      /* unreachable host: try the other */
    }
  }
  return false;
}

/** Bluesky rkey = last URI segment (at://did/app.bsky.feed.post/RKEY). */
export function blueskyRkey(uri: string): string {
  return uri.split('/').pop() ?? '';
}

/** Ids saved as "a,b" (an album) delete every part, first one decides. */
function parts(remoteId: string): string[] {
  return remoteId.split(',').map((s) => s.trim()).filter(Boolean);
}

/**
 * Delete one post on its network. Throws DeleteUnsupported when the network
 * can't, and a plain Error (retried by the queue) when it refused.
 */
export async function deleteOnNetwork(c: ChannelRow, t: TokenRow, remoteId: string): Promise<DeleteOutcome> {
  const id = remoteId.trim();
  if (!id) throw new Error('This post has no id on the network.');
  if (IN_APP_ONLY[c.provider]) throw new DeleteUnsupported(IN_APP_ONLY[c.provider]);

  switch (c.provider) {
    case 'facebook': {
      const tok = await accessToken(c, t);
      for (const p of parts(id)) {
        await check(
          await fetch(`${FB_GRAPH}/${encodeURIComponent(p)}`, { method: 'DELETE', body: new URLSearchParams({ access_token: tok }) }),
          'Facebook',
        );
      }
      return 'deleted';
    }
    case 'instagram': {
      // Instagram Login tokens live on graph.instagram.com; older channels
      // connected through a Facebook Page answer on graph.facebook.com.
      // Meta can answer yes and leave the post up, so a yes is only
      // believed once the post no longer loads.
      const tok = await accessToken(c, t);
      if (igLoginToken(tok)) throw new DeleteUnsupported(IG_DELETE_IN_APP);
      const answers: string[] = [];
      const tries = [
        () => fetch(`${IG_GRAPH}/${encodeURIComponent(id)}?access_token=${encodeURIComponent(tok)}`, { method: 'DELETE' }),
        () => fetch(`${FB_GRAPH}/${encodeURIComponent(id)}`, { method: 'DELETE', body: new URLSearchParams({ access_token: tok }) }),
      ];
      for (const attempt of tries) {
        const r = await attempt();
        const j: any = await r.json().catch(() => ({}));
        const saidYes = (r.ok && j?.success !== false) || r.status === 404 || isGone(errText(j));
        if (saidYes && !(await igStillLive(id, tok))) return 'deleted';
        answers.push(saidYes ? 'Instagram said yes, but the post is still up' : errText(j));
      }
      if (answers.some((a) => NOT_ALLOWED.test(a) || /still up/.test(a))) {
        throw new DeleteUnsupported(IG_DELETE_IN_APP);
      }
      throw new Error(`Instagram refused the delete: ${answers[0]}. If it keeps failing, delete it in the Instagram app.`);
    }
    case 'threads': {
      const tok = await accessToken(c, t);
      await check(await fetch(`${THREADS_API}/${encodeURIComponent(id)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${tok}` } }), 'Threads');
      return 'deleted';
    }
    case 'x': {
      const tok = await accessToken(c, t);
      for (const p of parts(id)) {
        await check(await fetch(`${X_API}/tweets/${encodeURIComponent(p)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${tok}` } }), 'X');
      }
      return 'deleted';
    }
    case 'youtube': {
      const tok = await accessToken(c, t);
      await check(await fetch(`${YT_API}/videos?id=${encodeURIComponent(id)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${tok}` } }), 'YouTube');
      return 'deleted';
    }
    case 'bluesky': {
      const { token, pdsHost } = await blueskySession(c, t);
      for (const p of parts(id)) {
        await check(
          await fetch(`${bskyApi(pdsHost)}/com.atproto.repo.deleteRecord`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ repo: c.external_id, collection: 'app.bsky.feed.post', rkey: blueskyRkey(p) }),
          }),
          'Bluesky',
        );
      }
      return 'deleted';
    }
    case 'mastodon': {
      const tok = await accessToken(c, t);
      const base = instanceBase(c);
      for (const p of parts(id)) {
        await check(
          await fetch(`${base}/api/v1/statuses/${encodeURIComponent(p)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${tok}` } }),
          'Mastodon',
        );
      }
      return 'deleted';
    }
    case 'linkedin': {
      const tok = await accessToken(c, t);
      await check(
        await liFetch(`${LI_API}/rest/posts/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${tok}`, 'X-Restli-Protocol-Version': '2.0.0', 'X-RestLi-Method': 'DELETE' },
        }),
        'LinkedIn',
      );
      return 'deleted';
    }
    case 'pinterest': {
      const tok = pinContentToken(await accessToken(c, t));
      for (const p of parts(id)) {
        await check(await fetch(`${pinContentApi()}/pins/${encodeURIComponent(p)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${tok}` } }), 'Pinterest');
      }
      return 'deleted';
    }
    case 'gmb': {
      if (!/^accounts\/[^/]+\/locations\/[^/]+\/localPosts\/[^/]+$/.test(id)) {
        throw new DeleteUnsupported('This Google Business post has no usable id, delete it in Google Business Profile.');
      }
      const tok = await accessToken(c, t);
      await check(await fetch(`${GMB_API}/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${tok}` } }), 'Google Business');
      return 'deleted';
    }
    case 'telegram': {
      const tok = await accessToken(c, t);
      for (const p of parts(id)) {
        const r = await fetch(`${TG_API}/bot${tok}/deleteMessage`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ chat_id: c.external_id, message_id: Number(p) }),
        });
        const j: any = await r.json().catch(() => ({}));
        if (j?.ok === true || GONE.test(errText(j))) continue;
        if (/can't be deleted|can not be deleted|cannot be deleted/i.test(errText(j))) {
          throw new DeleteUnsupported(
            'Telegram only lets bots delete messages from the last 48 hours (or with the "Delete messages" admin right). Delete it in Telegram.',
          );
        }
        throw new Error(`Telegram refused the delete: ${errText(j)}`);
      }
      return 'deleted';
    }
    case 'discord': {
      const tok = await accessToken(c, t);
      await check(
        await fetch(`${DISCORD_API}/channels/${encodeURIComponent(c.external_id)}/messages/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          headers: { Authorization: `Bot ${tok}` },
        }),
        'Discord',
      );
      return 'deleted';
    }
    case 'vk': {
      const tok = await accessToken(c, t);
      const r = await fetch(`${VK_API}/wall.delete`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ access_token: tok, v: '5.131', owner_id: `-${c.external_id}`, post_id: id }),
        signal: AbortSignal.timeout(30000),
      });
      const j: any = await r.json().catch(() => ({}));
      if (j?.response === 1 || GONE.test(errText(j))) return 'deleted';
      throw new Error(`VK refused the delete: ${errText(j)}`);
    }
    case 'wordpress': {
      const pass = await accessToken(c, t);
      const user = String(c.metadata?.username ?? '').trim();
      await check(
        await fetch(`${siteBase(c)}/wp-json/wp/v2/posts/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          headers: { Authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}` },
        }),
        'WordPress',
      );
      return 'trashed';
    }
    case 'ghost': {
      const jwt = ghostJwt(await accessToken(c, t));
      await check(
        await fetch(`${siteBase(c)}/ghost/api/admin/posts/${encodeURIComponent(id)}/`, { method: 'DELETE', headers: { Authorization: `Ghost ${jwt}` } }),
        'Ghost',
      );
      return 'deleted';
    }
    case 'devto': {
      const key = await accessToken(c, t);
      await check(
        await fetch(`${DEVTO_API}/articles/${encodeURIComponent(id)}`, {
          method: 'PUT',
          headers: { 'api-key': key, 'content-type': 'application/json' },
          body: JSON.stringify({ article: { published: false } }),
        }),
        'Dev.to',
      );
      return 'unpublished';
    }
    case 'hashnode': {
      const pat = await accessToken(c, t);
      const r = await fetch(HASHNODE_API, {
        method: 'POST',
        headers: { 'content-type': 'application/json', Authorization: pat },
        body: JSON.stringify({ query: 'mutation Rm($id: ID!) { removePost(input: { id: $id }) { post { id } } }', variables: { id } }),
      });
      const j: any = await r.json().catch(() => ({}));
      if (r.ok && !j?.errors?.length) return 'deleted';
      if (GONE.test(errText(j))) return 'deleted';
      throw new Error(`Hashnode refused the delete: ${errText(j)}`);
    }
    default:
      throw new DeleteUnsupported(`${c.provider} does not let apps delete posts. Delete it on the network itself.`);
  }
}

/* --------------------------------- jobs --------------------------------- */

export async function handleDeletePostTarget(job: Job): Promise<void> {
  const postTargetId = String((job.payload ?? {}).post_target_id ?? '');
  if (!postTargetId) throw new Error(`job ${job.id}: missing post_target_id`);
  debug(`delete_post_target ${postTargetId} (job ${job.id})`);

  // The target's row went with the post, so the job itself says what to delete.
  const remoteId = String(job.payload?.remote_id ?? '');
  const channelId = String(job.payload?.channel_id ?? '');
  if (!remoteId || !channelId) {
    warn(`delete_post_target ${postTargetId}: queued without the post's network id, left live`);
    return;
  }
  // The post's row in Latest posts outlives it: it shows how the delete went.
  const note = async (body: Record<string, unknown>) => {
    const id = String(job.payload?.channel_post_id ?? '');
    if (id) await patchChannelPost(id, body).catch(() => undefined);
  };
  const ch = await getChannel(channelId);
  if (!ch) {
    info(`channel for target ${postTargetId} gone, ${remoteId} left live`);
    return;
  }
  if (ch.c.status && ch.c.status !== 'connected') {
    info(`${ch.c.provider} ${remoteId}: channel disconnected, left live`);
    await note({ delete_error: 'This channel is disconnected. Reconnect it in Connect, then try again.' });
    return;
  }

  try {
    const how = await deleteOnNetwork(ch.c, ch.t, remoteId);
    info(`remote post ${how} ${ch.c.provider}/${remoteId}`);
    await note({ deleted_at: new Date().toISOString(), delete_outcome: how, delete_error: null });
  } catch (e) {
    const msg = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    await note({ delete_error: msg });
    if (e instanceof DeleteUnsupported) {
      info(`${ch.c.provider} ${remoteId}: ${msg}, left live`);
      return;
    }
    warn(`delete_post_target failed: ${msg}`);
    throw new Error(msg);
  }
}

interface ChannelPostRow {
  id: string;
  channel_id: string;
  provider: string;
  external_id: string;
  deleted_at: string | null;
}

async function patchChannelPost(id: string, body: Record<string, unknown>): Promise<void> {
  await rest(`/rest/v1/channel_posts?id=eq.${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify(body),
  });
}

/** The Posts view's delete: any listed post, Sosial's or not (p248). */
export async function handleDeleteChannelPost(job: Job): Promise<void> {
  const postId = String((job.payload ?? {}).channel_post_id ?? '');
  if (!postId) throw new Error(`job ${job.id}: missing channel_post_id`);
  const rows = await rest<ChannelPostRow[]>(
    `/rest/v1/channel_posts?id=eq.${encodeURIComponent(postId)}&select=id,channel_id,provider,external_id,deleted_at&limit=1`,
  );
  const row = rows?.[0];
  if (!row || row.deleted_at) return;
  const ch = await getChannel(row.channel_id);
  if (!ch) {
    await patchChannelPost(row.id, { delete_error: 'The channel is gone, so Sosial can no longer reach this post.' });
    return;
  }
  if (ch.c.status && ch.c.status !== 'connected') {
    await patchChannelPost(row.id, { delete_error: 'This channel is disconnected. Reconnect it in Connect, then try again.' });
    return;
  }
  try {
    const how = await deleteOnNetwork(ch.c, ch.t, row.external_id);
    await patchChannelPost(row.id, { deleted_at: new Date().toISOString(), delete_outcome: how, delete_error: null });
    info(`channel post ${how} ${row.provider}/${row.external_id}`);
  } catch (e) {
    const msg = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    await patchChannelPost(row.id, { delete_error: msg }).catch(() => undefined);
    if (e instanceof DeleteUnsupported) return;
    warn(`delete_channel_post ${row.provider}/${row.external_id} failed: ${msg}`);
    throw new Error(msg);
  }
}

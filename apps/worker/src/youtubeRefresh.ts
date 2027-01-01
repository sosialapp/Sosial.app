/**
 * Google lets us keep YouTube text (comments, names, video titles, pictures)
 * for 30 days, then it must be refreshed or deleted. The sweeps only read a
 * channel's latest videos and skip threads that did not change, so older rows
 * would age out. This job reads them again by id, 50 for 1 unit: what is still
 * on YouTube is updated, what is gone there is deleted here.
 *
 * Queued once a day per channel by enqueue_youtube_refresh() (p389). Rows it
 * could not reach for 29 days are deleted by youtube_data_cleanup() (p389).
 */
import type { Job } from './db';
import { rest } from './db';
import { info } from './logger';
import { restPatch } from './rest';
import { YT_API, accessToken, getChannel, jget, num } from './stats';

const DAY_MS = 24 * 60 * 60_000;
/** Read a row again once it is this old: nine days left to try again. */
export const REFRESH_AFTER_DAYS = 20;
/** One YouTube read takes 50 ids. */
const BATCH = 50;
/** Most rows of one kind per run; the rest follow the next day. */
const MAX_ROWS = 1000;

interface CommentRow { id: string; external_id: string }
interface VideoRow { external_id: string }

const enc = encodeURIComponent;
const quoted = (ids: string[]): string => ids.map((id) => `"${enc(id)}"`).join(',');
const batches = <T>(rows: T[]): T[][] =>
  Array.from({ length: Math.ceil(rows.length / BATCH) }, (_, i) => rows.slice(i * BATCH, (i + 1) * BATCH));

const del = (path: string) => rest(`/rest/v1/${path}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
const patch = (path: string, body: Record<string, unknown>) =>
  rest(`/rest/v1/${path}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(body) });

/** The list YouTube returned, or an error: a refused read must never look like
 *  "all of these are gone", or it would delete a channel's comments. */
export function itemsOf(j: any): any[] {
  if (!Array.isArray(j?.items)) throw new Error(j?.error?.message ?? 'YouTube refused the read.');
  return j.items;
}

async function refreshComments(channelId: string, auth: Record<string, string>, before: string, now: string): Promise<[number, number]> {
  const rows = await rest<CommentRow[]>(
    `/rest/v1/comments?channel_id=eq.${enc(channelId)}&synced_at=lt.${enc(before)}&select=id,external_id&order=synced_at.asc&limit=${MAX_ROWS}`,
  );
  let kept = 0;
  let gone = 0;
  for (const batch of batches(rows ?? [])) {
    const items = itemsOf(await jget(
      `${YT_API}/comments?part=snippet&textFormat=plainText&id=${enc(batch.map((r) => r.external_id).join(','))}`, auth,
    ));
    const live = new Map(items.map((c: any) => [String(c?.id ?? ''), c.snippet ?? {}]));
    const missing: string[] = [];
    for (const row of batch) {
      const sn = live.get(row.external_id);
      if (!sn) { missing.push(row.id); continue; }
      const text = sn.textOriginal ?? sn.textDisplay;
      await restPatch('comments', row.id, {
        ...(typeof text === 'string' ? { body: text } : {}),
        ...(sn.authorDisplayName ? { author_name: String(sn.authorDisplayName) } : {}),
        author_avatar: sn.authorProfileImageUrl ?? null,
        synced_at: now,
      });
      kept += 1;
    }
    if (missing.length) await del(`comments?id=in.(${quoted(missing)})`);
    gone += missing.length;
  }
  return [kept, gone];
}

async function refreshVideos(channelId: string, auth: Record<string, string>, before: string, now: string): Promise<[number, number]> {
  const ch = `channel_id=eq.${enc(channelId)}`;
  const [posts, threads] = await Promise.all([
    rest<VideoRow[]>(`/rest/v1/channel_posts?${ch}&fetched_at=lt.${enc(before)}&select=external_id&order=fetched_at.asc&limit=${MAX_ROWS}`),
    rest<VideoRow[]>(`/rest/v1/comment_posts?${ch}&synced_at=lt.${enc(before)}&select=external_id&order=synced_at.asc&limit=${MAX_ROWS}`),
  ]);
  const ids = [...new Set([...(posts ?? []), ...(threads ?? [])].map((r) => String(r.external_id)).filter(Boolean))];
  let kept = 0;
  let gone = 0;
  for (const batch of batches(ids)) {
    const items = itemsOf(await jget(`${YT_API}/videos?part=snippet,statistics&id=${enc(batch.join(','))}`, auth));
    const live = new Map(items.map((v: any) => [String(v?.id ?? ''), v]));
    for (const id of batch) {
      const v = live.get(id);
      const one = `${ch}&external_id=eq.${enc(id)}`;
      if (!v) continue;
      const sn = v.snippet ?? {};
      const s = v.statistics ?? {};
      const thumbnail = sn.thumbnails?.medium?.url ?? sn.thumbnails?.default?.url ?? null;
      await patch(`channel_posts?${one}`, {
        body: sn.title ?? null, thumbnail, fetched_at: now,
        likes: num(s.likeCount), comments: num(s.commentCount), views: s.viewCount == null ? null : num(s.viewCount),
      });
      await patch(`comment_posts?${one}`, { body: sn.title ?? null, thumbnail, synced_at: now });
      kept += 1;
    }
    const missing = batch.filter((id) => !live.has(id));
    if (missing.length) {
      const list = quoted(missing);
      await del(`comments?${ch}&external_post_id=in.(${list})`);
      await del(`comment_posts?${ch}&external_id=in.(${list})`);
      await del(`channel_posts?${ch}&external_id=in.(${list})`);
      // The numbers of a deleted video go too; the post made in Sosial stays.
      const targets = await rest<{ id: string }[]>(`/rest/v1/post_targets?${ch}&remote_id=in.(${list})&select=id`);
      if (targets?.length) await del(`post_stats?post_target_id=in.(${quoted(targets.map((t) => t.id))})`);
      gone += missing.length;
    }
  }
  return [kept, gone];
}

export async function handleYoutubeRefresh(job: Job): Promise<void> {
  const found = await getChannel(String(job.payload?.channel_id ?? ''));
  if (!found || found.c.provider !== 'youtube' || !['connected', 'inactive'].includes(String(found.c.status))) return;
  const auth = { Authorization: `Bearer ${await accessToken(found.c, found.t)}` };
  const now = new Date().toISOString();
  const before = new Date(Date.now() - REFRESH_AFTER_DAYS * DAY_MS).toISOString();
  const [vKept, vGone] = await refreshVideos(found.c.id, auth, before, now);
  const [cKept, cGone] = await refreshComments(found.c.id, auth, before, now);
  info(`youtube_refresh channel ${found.c.id}: videos ${vKept} refreshed, ${vGone} gone; comments ${cKept} refreshed, ${cGone} gone`);
}

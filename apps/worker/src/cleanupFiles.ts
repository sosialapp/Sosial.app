/**
 * cleanup_files: delete the stored files of a workspace, account or channel
 * that is gone (p355). Deleting the database rows never touches the bytes, so
 * a trigger queues this job in the same transaction as the delete.
 *
 * It only ever works inside folders named after the deleted id, and stops when
 * that id still exists.
 */
import { rest } from './db';
import type { Job } from './db';
import { env } from './env';
import { info } from './logger';
import { supabaseListFolder, supabaseRemoveMany } from './rest';
import { r2Configured, r2ListKeys, r2Remove } from './storage';

/** 'chats': the files customers sent to a WhatsApp number whose chats were
 *  removed 90 days after it was disconnected (p364). The channel still exists. */
export type FileOwner = 'workspace' | 'user' | 'channel' | 'chats';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TABLE: Record<FileOwner, string> = { workspace: 'workspaces', user: 'profiles', channel: 'connected_channels', chats: 'conversations' };
/** Stop well inside the worker's 120 s job limit; the rest goes to a new job. */
const BUDGET_MS = 60_000;
const PARALLEL = 10;

/** Where an owner's files live: key prefixes in the media store, and folders
 *  (or single files) in the Supabase Storage buckets. */
export function filePlaces(owner: FileOwner, id: string, mediaEnv: string, workspaceId = ''): {
  store: string[];
  folders: { bucket: string; folder: string }[];
  files: { bucket: string; path: string }[];
} {
  if (!UUID.test(id)) throw new Error('cleanup_files: not an id');
  if (owner === 'user') {
    return { store: [], folders: [{ bucket: 'avatars', folder: id }, { bucket: 'report-media', folder: id }], files: [] };
  }
  // Files customers sent on WhatsApp: chat-files/<env>/<workspace>/<channel>/.
  const chats = UUID.test(workspaceId) ? [`chat-files/${mediaEnv}/${workspaceId}/${id}/`] : [];
  if (owner === 'chats') return { store: chats, folders: [], files: [] };
  if (owner === 'channel') {
    return { store: chats, folders: [], files: [{ bucket: 'channel-avatars', path: `${id}.jpg` }] };
  }
  // <env>/<workspace> is every upload, api-temp/<workspace> API uploads, and
  // <workspace> the first uploads from before the media store.
  const media = [`${mediaEnv}/${id}`, `api-temp/${id}`, id];
  return {
    store: [...media.map((p) => `post-media/${p}/`), `link-files/${mediaEnv}/${id}/`, `chat-files/${mediaEnv}/${id}/`],
    folders: [...media.map((folder) => ({ bucket: 'post-media', folder })), { bucket: 'avatars', folder: `teams/${id}` }],
    files: [],
  };
}

export async function handleCleanupFiles(job: Job): Promise<void> {
  const owner = String(job.payload?.owner ?? '') as FileOwner;
  const id = String(job.payload?.id ?? '');
  if (!Object.hasOwn(TABLE, owner)) throw new Error(`job ${job.id}: unknown file owner`);
  const mediaEnv = env('MEDIA_ENV', 'prod').replace(/[^\w-]/g, '') || 'prod';
  const workspaceId = String(job.payload?.workspace_id ?? '');
  const places = filePlaces(owner, id, mediaEnv, workspaceId);

  const alive = await rest<{ id: string }[]>(`/rest/v1/${TABLE[owner]}?${owner === 'chats' ? 'channel_id' : 'id'}=eq.${id}&select=id&limit=1`);
  if (!Array.isArray(alive)) throw new Error(`job ${job.id}: could not check the ${owner}`);
  if (alive.length) {
    info(`cleanup_files ${owner} ${id}: still exists, nothing deleted`);
    return;
  }

  const until = Date.now() + BUDGET_MS;
  let removed = 0;
  if (r2Configured()) {
    for (const prefix of places.store) {
      for (;;) {
        const keys = (await r2ListKeys(prefix)).filter((k) => k.startsWith(prefix));
        if (!keys.length) break;
        for (let i = 0; i < keys.length; i += PARALLEL) {
          if (Date.now() > until) {
            await rest('/rest/v1/job_queue?on_conflict=idempotency_key', {
              method: 'POST',
              headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
              body: JSON.stringify([{
                kind: 'cleanup_files',
                payload: { owner, id, ...(workspaceId ? { workspace_id: workspaceId } : {}) },
                idempotency_key: `cleanup_files:${owner}:${id}:after:${job.id}`,
              }]),
            });
            info(`cleanup_files ${owner} ${id}: ${removed} files deleted, more to go`);
            return;
          }
          const batch = keys.slice(i, i + PARALLEL);
          await Promise.all(batch.map((k) => r2Remove(k)));
          removed += batch.length;
        }
      }
    }
  }
  for (const { bucket, folder } of places.folders) {
    const paths = await supabaseListFolder(bucket, folder);
    if (paths.length) await supabaseRemoveMany(bucket, paths);
    removed += paths.length;
  }
  for (const { bucket, path } of places.files) await supabaseRemoveMany(bucket, [path]);
  info(`cleanup_files ${owner} ${id}: ${removed} files deleted`);
}

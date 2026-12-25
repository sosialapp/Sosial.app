import 'server-only';
import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { s3Target } from '@/lib/s3Env';
import { ingestRemoteMedia } from '@/lib/apiPaygMediaIngest';
import { formatPaygBytes } from '@/lib/apiPaygMediaLimits';
import { IMAGE_MAX_BYTES, VIDEO_MAX_BYTES } from '@/lib/mediaLimits';
import { deleteObject, finishDirectUpload, startDirectUpload } from '@/lib/directUpload';

/**
 * upload_media for the MCP: put a file into the workspace media library and
 * return its media_id for create_post. Three ways in, because MCP clients
 * differ in what they can do:
 *  - url:          a public https link, copied into the library server-side.
 *  - data_base64:  small files sent inline (chat clients with no shell).
 *  - direct:       filename + byte_size returns a one-hour upload link the
 *                  agent PUTs the file to (agents with a shell, e.g. curl),
 *                  or one link per part above ~5 GB; then a second call
 *                  with media_id checks and finishes it.
 * Same caps as the web upload: images 5 GB (shrunk per network at publish),
 * videos 10 GB, and the plan's storage quota.
 */

const MB = 1024 * 1024;
export const UPLOAD_IMAGE_MAX = IMAGE_MAX_BYTES;
export const UPLOAD_VIDEO_MAX = VIDEO_MAX_BYTES;
export const INLINE_MAX = 8 * MB;

const MIME_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  heic: 'image/heic', mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', m4v: 'video/x-m4v',
};

export type UploadResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; code: 'validation_failed' | 'not_found' | 'internal_error'; message: string };

const bad = (message: string): UploadResult => ({ ok: false, code: 'validation_failed', message });

export function safeFilename(name: string): string {
  const base = (name.split(/[\\/]/).pop() ?? '').trim();
  const cleaned = base.replace(/[^\w.\-]+/g, '_').replace(/^_+|_+$/g, '');
  return (cleaned || 'upload').slice(0, 120);
}

export function mimeFor(filename: string, given?: string): string | null {
  const g = (given ?? '').split(';')[0].trim().toLowerCase();
  if (/^(image|video)\/[\w.+-]+$/.test(g)) return g;
  const ext = filename.toLowerCase().match(/\.([a-z0-9]{2,4})$/)?.[1];
  return ext ? MIME_BY_EXT[ext] ?? null : null;
}

/** Recognise the file from its first bytes, so a mislabelled upload is caught. */
export function sniffMime(b: Uint8Array): string | null {
  const at = (i: number, ...v: number[]) => v.every((x, j) => b[i + j] === x);
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return 'image/png';
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return 'image/gif';
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  if (at(0, 0x1a, 0x45, 0xdf, 0xa3)) return 'video/webm';
  if (at(4, 0x66, 0x74, 0x79, 0x70)) {
    const brand = String.fromCharCode(...b.slice(8, 12));
    if (/^(heic|heix|mif1|msf1)/.test(brand)) return 'image/heic';
    if (brand === 'qt  ') return 'video/quicktime';
    return 'video/mp4';
  }
  return null;
}

export const capFor = (kind: 'image' | 'video') => (kind === 'video' ? UPLOAD_VIDEO_MAX : UPLOAD_IMAGE_MAX);

async function storageLeft(admin: SupabaseClient, workspaceId: string): Promise<number | null> {
  try {
    const [u, l] = await Promise.all([
      admin.rpc('workspace_storage_used', { p_workspace_id: workspaceId }),
      admin.rpc('workspace_storage_limit', { p_workspace_id: workspaceId }),
    ]);
    const used = Number(u.data);
    const limit = Number(l.data);
    if (u.data == null || l.data == null || !Number.isFinite(used) || !Number.isFinite(limit)) return null;
    return Math.max(0, limit - used);
  } catch {
    return null;
  }
}

function storagePathFor(workspaceId: string, mediaId: string, filename: string): string {
  const env = (process.env.MEDIA_ENV || 'prod').replace(/[^\w-]/g, '') || 'prod';
  return `${env}/${workspaceId}/${mediaId}/${filename}`;
}

const readyData = (id: string, kind: string, mime: string, bytes: number, filename: string) => ({
  media_id: id,
  status: 'ready',
  kind,
  mime_type: mime,
  byte_size: bytes,
  filename,
  note: 'In the media library. Pass media_id in create_post media_ids to attach it.',
});

export async function uploadMedia(
  admin: SupabaseClient,
  ctx: { workspaceId: string; userId: string },
  args: { url?: string; data_base64?: string; filename?: string; mime_type?: string; byte_size?: number; media_id?: string },
): Promise<UploadResult> {
  const ways = [args.url, args.data_base64, args.media_id].filter((v) => v !== undefined).length;
  if (ways > 1) return bad('Pass only one of url, data_base64 or media_id.');

  /* -------- public link: copy it in, like create_post media_urls -------- */
  if (args.url) {
    const got = await ingestRemoteMedia(admin, {
      url: args.url,
      workspaceId: ctx.workspaceId,
      userId: ctx.userId,
      maxImageBytes: UPLOAD_IMAGE_MAX,
      maxVideoBytes: UPLOAD_VIDEO_MAX,
      label: 'url',
    });
    if (!got.ok) return bad(`url: ${got.error}`);
    return { ok: true, data: readyData(got.mediaId, got.kind, got.mime, got.byteSize, safeFilename(new URL(args.url).pathname)) };
  }

  const target = s3Target(process.env);
  if (!target) return { ok: false, code: 'internal_error', message: 'Media storage is not configured.' };

  /* ------------- finish a direct upload: check what arrived ------------- */
  if (args.media_id) {
    const { data: row } = await admin
      .from('media_assets')
      .select('id, kind, mime_type, status, storage_path, original_filename, uploaded_by')
      .eq('id', args.media_id)
      .eq('workspace_id', ctx.workspaceId)
      .maybeSingle();
    const r = row as { id: string; kind: 'image' | 'video'; mime_type: string; status: string; storage_path: string; original_filename: string } | null;
    if (!r) return { ok: false, code: 'not_found', message: 'media_id is not in this team’s media library.' };
    if (r.status === 'ready') {
      const { data: done } = await admin.from('media_assets').select('byte_size').eq('id', r.id).maybeSingle();
      return { ok: true, data: readyData(r.id, r.kind, r.mime_type, Number((done as { byte_size?: number } | null)?.byte_size ?? 0), r.original_filename) };
    }
    if (r.status !== 'uploading') return bad(`This upload is ${r.status}. Start a new one with filename and byte_size.`);
    const done = await finishDirectUpload(target, r.storage_path);
    if (!done.ok) {
      return bad(done.missing
        ? `${done.message} Then call upload_media with media_id again.`
        : done.message);
    }
    const size = done.size;
    const fail = async (message: string): Promise<UploadResult> => {
      await deleteObject(target, r.storage_path);
      await admin.from('media_assets').update({ status: 'failed' }).eq('id', r.id);
      return bad(message);
    };
    if (!size) return fail('The uploaded file is empty. Start a new upload.');
    if (size > capFor(r.kind)) return fail(`The file is larger than ${formatPaygBytes(capFor(r.kind))}.`);
    const left = await storageLeft(admin, ctx.workspaceId);
    // workspace_storage_used counts ready rows only, so this one is not in it yet.
    if (left !== null && size > left) return fail('Not enough storage left on this plan.');
    const { error } = await admin.from('media_assets').update({ status: 'ready', byte_size: size }).eq('id', r.id);
    if (error) return { ok: false, code: 'internal_error', message: 'Could not finish the upload. Try again.' };
    return { ok: true, data: readyData(r.id, r.kind, r.mime_type, size, r.original_filename) };
  }

  if (!args.filename) return bad('Pass url, or filename with data_base64 or byte_size, or media_id to finish an upload.');
  const filename = safeFilename(args.filename);

  /* ------------------- inline bytes: small files only ------------------- */
  if (args.data_base64 !== undefined) {
    const b64 = args.data_base64.replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
    if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(b64)) return bad('data_base64 is not valid base64.');
    const bytes = Buffer.from(b64, 'base64');
    if (!bytes.length) return bad('data_base64 is empty.');
    if (bytes.length > INLINE_MAX) {
      return bad(`Inline uploads are limited to ${formatPaygBytes(INLINE_MAX)}. For a bigger file pass filename and byte_size instead and PUT it to the returned upload_url.`);
    }
    const mime = sniffMime(bytes) ?? mimeFor(filename, args.mime_type);
    if (!mime) return bad('Only image and video files can be uploaded (JPG, PNG, WebP, GIF, HEIC, MP4, MOV, WebM).');
    const kind: 'image' | 'video' = mime.startsWith('video/') ? 'video' : 'image';
    if (bytes.length > capFor(kind)) return bad(`The file is larger than ${formatPaygBytes(capFor(kind))}.`);
    const left = await storageLeft(admin, ctx.workspaceId);
    if (left !== null && bytes.length > left) return bad('Not enough storage left on this plan.');

    const mediaId = randomUUID();
    const storagePath = storagePathFor(ctx.workspaceId, mediaId, filename);
    const link = await startDirectUpload(target, storagePath, mime, bytes.length);
    const put = 'url' in link
      ? await fetch(link.url, {
        method: 'PUT',
        headers: { 'Content-Type': mime, 'Content-Length': String(bytes.length) },
        body: new Uint8Array(bytes),
      }).catch(() => null)
      : null;
    if (!put?.ok) return { ok: false, code: 'internal_error', message: 'Storage rejected the upload. Try again.' };
    const { error } = await admin.from('media_assets').insert({
      id: mediaId,
      workspace_id: ctx.workspaceId,
      uploaded_by: ctx.userId,
      storage_path: storagePath,
      storage_backend: 'r2',
      kind,
      mime_type: mime,
      byte_size: bytes.length,
      original_filename: filename,
      status: 'ready',
    });
    if (error) {
      await deleteObject(target, storagePath);
      return { ok: false, code: 'internal_error', message: 'Could not save the media record.' };
    }
    return { ok: true, data: readyData(mediaId, kind, mime, bytes.length, filename) };
  }

  /* --------------- direct upload: hand out a PUT link ----------------- */
  if (!args.byte_size) return bad('Pass byte_size (the file size in bytes) to get an upload link, or data_base64 for a small file.');
  const mime = mimeFor(filename, args.mime_type);
  if (!mime) return bad('Only image and video files can be uploaded. Pass mime_type, or a filename ending in .jpg, .png, .webp, .gif, .heic, .mp4, .mov or .webm.');
  const kind: 'image' | 'video' = mime.startsWith('video/') ? 'video' : 'image';
  if (args.byte_size > capFor(kind)) return bad(`The file is larger than ${formatPaygBytes(capFor(kind))}.`);
  const left = await storageLeft(admin, ctx.workspaceId);
  if (left !== null && args.byte_size > left) return bad('Not enough storage left on this plan.');

  const mediaId = randomUUID();
  const storagePath = storagePathFor(ctx.workspaceId, mediaId, filename);
  const { error } = await admin.from('media_assets').insert({
    id: mediaId,
    workspace_id: ctx.workspaceId,
    uploaded_by: ctx.userId,
    storage_path: storagePath,
    storage_backend: 'r2',
    kind,
    mime_type: mime,
    byte_size: args.byte_size,
    original_filename: filename,
    status: 'uploading',
  });
  if (error) return { ok: false, code: 'internal_error', message: 'Could not start the upload.' };
  let link;
  try {
    link = await startDirectUpload(target, storagePath, mime, args.byte_size);
  } catch {
    await admin.from('media_assets').update({ status: 'failed' }).eq('id', mediaId);
    return { ok: false, code: 'internal_error', message: 'Storage could not start the upload. Try again.' };
  }
  if ('url' in link) {
    return {
      ok: true,
      data: {
        media_id: mediaId,
        status: 'waiting_for_file',
        upload_url: link.url,
        method: 'PUT',
        headers: link.headers,
        expires_in: link.expiresIn,
        example: `curl -sS -X PUT -H "Content-Type: ${mime}" --data-binary @"<path to ${filename}>" "<upload_url>"`,
        next: 'PUT the raw file bytes to upload_url, then call upload_media with { media_id } to finish. Only then can create_post use it.',
      },
    };
  }
  return {
    ok: true,
    data: {
      media_id: mediaId,
      status: 'waiting_for_parts',
      method: 'PUT',
      part_size: link.partSize,
      parts: link.parts.map((p) => ({ part_number: p.partNumber, upload_url: p.url })),
      expires_in: link.expiresIn,
      example: `split -b ${link.partSize} -d -a 4 "<path to ${filename}>" part_   then: curl -sS -X PUT --data-binary @part_0000 "<parts[0].upload_url>", part_0001 to parts[1], and so on`,
      next: 'PUT every part to its upload_url, in order of part_number, then call upload_media with { media_id } to finish.',
    },
  };
}

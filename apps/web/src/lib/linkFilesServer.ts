import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { presign, type SignInput } from '@/lib/r2Sign';
import { parseListParts, s3Target, type S3Target } from '@/lib/s3Env';
import { SELL_FILE_MAX, formatBytes } from '@/lib/linkSelling';
import type { PlanKey } from '@/lib/billing/plans';

/**
 * Files sold on link pages (p201), server side. The bytes go straight
 * between the browser and the S3-compatible store (s3Env) on links this
 * module signs; the server only ever handles JSON. Keys live under link-files/ in the bucket,
 * private: buyers get a short download link once their payment is checked.
 */

/** ≤ this goes up in one PUT; bigger files use S3 multipart. */
export const SINGLE_PUT_MAX = 100 * 1024 * 1024;
const MIN_PART = 8 * 1024 * 1024;
const MAX_PARTS = 1000;
const PUT_TTL = 3600;
/** How long a buyer's download link works (they can open the thank-you page again for a new one). */
export const DOWNLOAD_TTL = 3600;

interface R2 extends S3Target {
  env: string;
}

/** The file store (any S3-compatible service), or null when none is set up. */
export function r2(): R2 | null {
  const target = s3Target();
  if (!target) return null;
  return { ...target, env: (process.env.MEDIA_ENV || 'prod').replace(/[^\w-]/g, '') || 'prod' };
}

export const filesConfigured = () => r2() !== null;

function sign(c: R2, method: SignInput['method'], key: string, query: Record<string, string> = {}, expires = PUT_TTL): string {
  return presign({ method, protocol: c.protocol, host: c.host, path: `${c.basePath}/${c.bucket}/${key}`, query, accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey, region: c.region, expires });
}

/** A URL-safe filename for the object key (the real name is kept in the row). */
export function safeName(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? 'file';
  return (base.replace(/[^\w.\-]+/g, '_').replace(/^_+|_+$/g, '') || 'file').slice(0, 120);
}

export function partSizeFor(total: number): number {
  const raw = Math.max(MIN_PART, Math.ceil(total / MAX_PARTS));
  const mib = 1024 * 1024;
  return Math.ceil(raw / mib) * mib;
}

export interface FileRow {
  id: string;
  workspace_id: string;
  object_key: string;
  name: string;
  byte_size: number;
  upload_id: string | null;
  status: 'uploading' | 'ready';
}
const COLS = 'id,workspace_id,object_key,name,byte_size,upload_id,status';

export async function fileRow(admin: SupabaseClient, workspaceId: string, id: string): Promise<FileRow | null> {
  const { data } = await admin.from('link_files').select(COLS).eq('id', id).eq('workspace_id', workspaceId).maybeSingle();
  return (data as FileRow | null) ?? null;
}

/** Why this upload can't start, or null. */
export async function uploadProblem(admin: SupabaseClient, workspaceId: string, plan: PlanKey, size: number): Promise<string | null> {
  const cap = SELL_FILE_MAX[plan];
  if (size > cap) return `Files on your plan can be up to ${formatBytes(cap)} each.`;
  const [{ data: used }, { data: limit }, { data: files }] = await Promise.all([
    admin.rpc('workspace_storage_used', { p_workspace_id: workspaceId }),
    admin.rpc('workspace_storage_limit', { p_workspace_id: workspaceId }),
    admin.from('link_files').select('byte_size').eq('workspace_id', workspaceId),
  ]);
  const fileBytes = ((files as { byte_size: number }[] | null) ?? []).reduce((n, f) => n + Number(f.byte_size || 0), 0);
  if (typeof limit === 'number' && typeof used === 'number' && used + fileBytes + size > limit) return 'Not enough storage left on your plan.';
  return null;
}

export type Started =
  | { fileId: string; mode: 'single'; url: string }
  | { fileId: string; mode: 'multipart'; partSize: number; totalParts: number };

/** Make the row and the upload link(s). */
export async function startUpload(admin: SupabaseClient, c: R2, workspaceId: string, userId: string, name: string, size: number, mime: string | null): Promise<Started> {
  const fileId = crypto.randomUUID();
  const key = `link-files/${c.env}/${workspaceId}/${fileId}/${safeName(name)}`;
  let uploadId: string | null = null;
  if (size > SINGLE_PUT_MAX) {
    const res = await fetch(sign(c, 'POST', key, { uploads: '' }), { method: 'POST' });
    const xml = await res.text();
    uploadId = /<UploadId>([^<]+)<\/UploadId>/.exec(xml)?.[1] ?? null;
    if (!res.ok || !uploadId) throw new Error(`Storage didn’t start the upload (${res.status}).`);
  }
  const { error } = await admin.from('link_files').insert({
    id: fileId,
    workspace_id: workspaceId,
    uploaded_by: userId,
    object_key: key,
    name: name.trim().slice(0, 200) || 'File',
    byte_size: size,
    mime_type: mime ? mime.slice(0, 200) : null,
    upload_id: uploadId,
    status: 'uploading',
  });
  if (error) throw new Error(error.message);
  if (!uploadId) return { fileId, mode: 'single', url: sign(c, 'PUT', key) };
  const partSize = partSizeFor(size);
  return { fileId, mode: 'multipart', partSize, totalParts: Math.ceil(size / partSize) };
}

export function partUrls(c: R2, row: FileRow, partNumbers: number[]): { partNumber: number; url: string }[] {
  if (!row.upload_id) return [];
  return partNumbers.map((n) => ({ partNumber: n, url: sign(c, 'PUT', row.object_key, { partNumber: String(n), uploadId: row.upload_id! }) }));
}

/** Finish the upload (multipart: stitch the parts), check the size, mark it ready. */
/** The parts the store holds for an upload (when the browser could not read their ETags). */
async function listedParts(c: R2, key: string, uploadId: string): Promise<{ partNumber: number; etag: string }[]> {
  const out: { partNumber: number; etag: string }[] = [];
  let marker: number | null = null;
  for (let page = 0; page < 20; page++) {
    const res = await fetch(sign(c, 'GET', key, { uploadId, ...(marker ? { 'part-number-marker': String(marker) } : {}) }, 300));
    if (!res.ok) throw new Error('Storage couldn’t list the uploaded parts. Try uploading it again.');
    const { parts, next } = parseListParts(await res.text());
    out.push(...parts);
    if (!next) break;
    marker = next;
  }
  return out;
}

export async function finishUpload(admin: SupabaseClient, c: R2, row: FileRow, sent: { partNumber: number; etag: string }[]): Promise<void> {
  if (row.upload_id) {
    const parts = sent.some((p) => !p.etag.replace(/"/g, '')) ? await listedParts(c, row.object_key, row.upload_id) : sent;
    const body = `<CompleteMultipartUpload>${[...parts]
      .sort((a, b) => a.partNumber - b.partNumber)
      .map((p) => `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${p.etag.replace(/[<>&]/g, '')}</ETag></Part>`)
      .join('')}</CompleteMultipartUpload>`;
    const res = await fetch(sign(c, 'POST', row.object_key, { uploadId: row.upload_id }), { method: 'POST', body, headers: { 'content-type': 'application/xml' } });
    const text = await res.text();
    if (!res.ok || /<Error>/.test(text)) throw new Error('Storage couldn’t put the file together. Try uploading it again.');
  }
  const head = await fetch(sign(c, 'HEAD', row.object_key, {}, 300), { method: 'HEAD' });
  if (!head.ok) throw new Error('The file didn’t arrive. Try uploading it again.');
  const size = Number(head.headers.get('content-length') ?? 0);
  const { error } = await admin.from('link_files').update({ status: 'ready', upload_id: null, ...(size > 0 ? { byte_size: size } : {}) }).eq('id', row.id);
  if (error) throw new Error(error.message);
}

/** Drop the file: the object (or the upload in flight) and its row. */
export async function removeFile(admin: SupabaseClient, c: R2, row: FileRow): Promise<void> {
  if (row.upload_id) await fetch(sign(c, 'DELETE', row.object_key, { uploadId: row.upload_id }, 300), { method: 'DELETE' }).catch(() => null);
  else await fetch(sign(c, 'DELETE', row.object_key, {}, 300), { method: 'DELETE' }).catch(() => null);
  await admin.from('link_files').delete().eq('id', row.id);
}

/** Download links for a buyer (the caller has checked the payment). */
export async function downloadLinks(admin: SupabaseClient, workspaceId: string, ids: string[]): Promise<{ name: string; size: number; url: string }[]> {
  const c = r2();
  if (!c || !ids.length) return [];
  const { data } = await admin.from('link_files').select(COLS).eq('workspace_id', workspaceId).eq('status', 'ready').in('id', ids);
  const rows = new Map(((data as FileRow[] | null) ?? []).map((r) => [r.id, r]));
  return ids
    .map((id) => rows.get(id))
    .filter((r): r is FileRow => !!r)
    .map((r) => {
      const ascii = r.name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
      const disposition = `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(r.name)}`;
      return { name: r.name, size: Number(r.byte_size), url: sign(c, 'GET', r.object_key, { 'response-content-disposition': disposition }, DOWNLOAD_TTL) };
    });
}

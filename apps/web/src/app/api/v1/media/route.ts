import { NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { unauthorized, verifyApiKey, type ApiKeyContext } from '@/lib/apiAuth';
import { startDirectUpload } from '@/lib/directUpload';
import { IMAGE_MAX_BYTES, VIDEO_MAX_BYTES, formatBytes } from '@/lib/mediaLimits';
import { apiTempUploadPath } from '@/lib/apiTempUpload';
import { meterPaygCall } from '@/lib/apiPaygMeter';
import { safeFetchFile } from '@/lib/mediaFetch';
import { s3Target } from '@/lib/s3Env';
import { presign } from '@/lib/r2Sign';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const GIB = 1024 ** 3;
const MAX_BYTES = 100 * 1024 * 1024;

function extOf(name: string, mime: string): string {
  const m = name.toLowerCase().split('?')[0].match(/\.([a-z0-9]{2,4})$/);
  if (m) return m[1];
  if (mime.includes('png')) return 'png';
  if (mime.includes('webp')) return 'webp';
  if (mime.includes('gif')) return 'gif';
  return mime.startsWith('video/') ? 'mp4' : 'jpg';
}

/**
 * JSON `{contentType, bytes, filename?}`: an upload link for big files
 * (images up to 50 MB, videos up to 10 GB). The client PUTs the file to
 * `upload.url` (or each part for a multipart upload), then calls
 * POST /api/v1/media/{id}/complete, which creates the temporary media.
 */
async function startUploadLink(
  req: Request,
  ctx: ApiKeyContext,
  b: { bytes?: unknown; contentType?: unknown; filename?: unknown },
): Promise<Response> {
  const mime = typeof b.contentType === 'string' ? b.contentType.trim().toLowerCase() : '';
  if (!/^(image|video)\/[a-z0-9.+-]+$/.test(mime)) {
    return NextResponse.json({ error: '`contentType` must be an image or video MIME type.', code: 'validation_failed' }, { status: 422 });
  }
  const bytes = Number(b.bytes);
  if (!Number.isInteger(bytes) || bytes <= 0) {
    return NextResponse.json({ error: '`bytes` must be the positive file size.', code: 'validation_failed' }, { status: 422 });
  }
  const kind: 'image' | 'video' = mime.startsWith('video/') ? 'video' : 'image';
  const cap = kind === 'video' ? VIDEO_MAX_BYTES : IMAGE_MAX_BYTES;
  if (bytes > cap) {
    return NextResponse.json({ error: `${kind === 'video' ? 'Videos' : 'Images'} can be up to ${formatBytes(cap)}.`, code: 'media_too_large' }, { status: 413 });
  }
  const target = s3Target(process.env);
  if (!target) return NextResponse.json({ error: 'Media storage is not configured.' }, { status: 503 });
  const id = randomUUID();
  let upload;
  try {
    upload = await startDirectUpload(target, apiTempUploadPath(ctx.workspaceId, id), mime, bytes);
  } catch {
    return NextResponse.json({ error: 'Could not start the upload. Try again.' }, { status: 502 });
  }
  return NextResponse.json(
    { id, kind, mimeType: mime, bytes, status: 'pending', upload, complete: `/api/v1/media/${id}/complete` },
    { status: 201 },
  );
}

/**
 * POST /api/v1/media
 * Temporary media upload (multipart `file`, JSON `{url}`, or JSON
 * `{contentType, bytes}` for an upload link; see startUploadLink). Bytes are kept
 * outside the Sosial library and deleted automatically after 7 days or earlier
 * via the cleanup job.
 */
export async function POST(req: Request) {
  const ctx = await verifyApiKey(req);
  if (!ctx) return unauthorized();
  if (ctx.rateLimited) return ctx.rateLimited;

  let bytes: Buffer;
  let mime = '';
  let filename = 'upload';
  const contentType = req.headers.get('content-type') ?? '';
  try {
    if (contentType.includes('multipart/form-data')) {
      const form = await req.formData();
      const file = form.get('file');
      if (!(file instanceof File)) {
        return NextResponse.json({ error: 'Send multipart form field `file`, or JSON {"url":"https://..."}.', code: 'validation_failed' }, { status: 422 });
      }
      filename = file.name || 'upload';
      mime = file.type || '';
      if (file.size > MAX_BYTES) return NextResponse.json({ error: 'File is larger than 100 MB. For bigger files send JSON {"contentType","bytes"} to get an upload link.', code: 'validation_failed' }, { status: 413 });
      bytes = Buffer.from(await file.arrayBuffer());
    } else {
      const b = (await req.json().catch(() => ({}))) as { url?: unknown; bytes?: unknown; contentType?: unknown; filename?: unknown };
      if (b.url === undefined && b.bytes !== undefined) return startUploadLink(req, ctx, b);
      if (typeof b.url !== 'string' || !URL.canParse(b.url)) {
        return NextResponse.json({ error: 'Send multipart `file`, or JSON {"url":"https://..."}.', code: 'validation_failed' }, { status: 422 });
      }
      const got = await safeFetchFile(b.url);
      if ('error' in got) return NextResponse.json({ error: got.error, code: 'validation_failed' }, { status: 422 });
      bytes = Buffer.from(got.bytes);
      filename = got.name;
      mime = got.mime;
    }
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Could not read upload.', code: 'validation_failed' }, { status: 400 });
  }

  if (!bytes.length) return NextResponse.json({ error: 'File is empty.', code: 'validation_failed' }, { status: 422 });
  if (bytes.length > MAX_BYTES) return NextResponse.json({ error: 'File is larger than 100 MB. For bigger files send JSON {"contentType","bytes"} to get an upload link.', code: 'validation_failed' }, { status: 413 });
  if (!mime) mime = bytes[0] === 0xff && bytes[1] === 0xd8 ? 'image/jpeg' : 'application/octet-stream';
  if (!mime.startsWith('image/') && !mime.startsWith('video/')) {
    return NextResponse.json({ error: 'Only image and video uploads are allowed.', code: 'validation_failed' }, { status: 415 });
  }
  const kind: 'image' | 'video' = mime.startsWith('video/') ? 'video' : 'image';

  return meterPaygCall(req, ctx, 'media_upload', async () => {
    const target = s3Target(process.env);
    if (!target) return NextResponse.json({ error: 'Media storage is not configured.' }, { status: 503 });
    const id = randomUUID();
    const storagePath = `api-temp/${ctx.workspaceId}/${id}.${extOf(filename, mime)}`;
    const objectKey = `post-media/${storagePath}`;
    const path = `${target.basePath}/${target.bucket}/${objectKey}`.replace(/\/{2,}/g, '/');
    const putUrl = presign({
      method: 'PUT',
      protocol: target.protocol,
      host: target.host,
      path,
      accessKeyId: target.accessKeyId,
      secretAccessKey: target.secretAccessKey,
      region: target.region,
      expires: 300,
    });
    const put = await fetch(putUrl, { method: 'PUT', body: bytes as unknown as BodyInit, headers: { 'Content-Type': mime } });
    if (!put.ok) return NextResponse.json({ error: 'Could not store the upload.' }, { status: 502 });

    const admin = supabaseAdmin();
    const { data: row, error } = await admin
      .from('api_temp_media')
      .insert({
        id,
        workspace_id: ctx.workspaceId,
        api_key_id: ctx.keyId,
        kind,
        mime_type: mime,
        byte_size: bytes.length,
        storage_path: storagePath,
      })
      .select('id, kind, mime_type, byte_size, expires_at')
      .single();
    if (error || !row) return NextResponse.json({ error: 'Could not save upload metadata.' }, { status: 500 });
    const getUrl = presign({
      method: 'GET',
      protocol: target.protocol,
      host: target.host,
      path,
      accessKeyId: target.accessKeyId,
      secretAccessKey: target.secretAccessKey,
      region: target.region,
      expires: 3600,
    });
    const r = row as { id: string; kind: string; mime_type: string; byte_size: number; expires_at: string };
    return NextResponse.json(
      {
        id: r.id,
        kind: r.kind,
        mimeType: r.mime_type,
        bytes: Number(r.byte_size),
        expiresAt: r.expires_at,
        url: getUrl,
      },
      { status: 201 },
    );
  });
}

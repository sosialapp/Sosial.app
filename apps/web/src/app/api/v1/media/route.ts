import { NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { unauthorized, verifyApiKey } from '@/lib/apiAuth';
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
 * POST /api/v1/media
 * Temporary media upload (multipart `file` or JSON `{url}`). Bytes are kept
 * outside the Sosial library and deleted automatically after 7 days or earlier
 * via the cleanup job. Minimum charge $0.002, then $0.01/GB.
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
      if (file.size > MAX_BYTES) return NextResponse.json({ error: 'File is larger than 100 MB.', code: 'validation_failed' }, { status: 413 });
      bytes = Buffer.from(await file.arrayBuffer());
    } else {
      const b = (await req.json().catch(() => ({}))) as { url?: unknown };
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
  if (bytes.length > MAX_BYTES) return NextResponse.json({ error: 'File is larger than 100 MB.', code: 'validation_failed' }, { status: 413 });
  if (!mime) mime = bytes[0] === 0xff && bytes[1] === 0xd8 ? 'image/jpeg' : 'application/octet-stream';
  if (!mime.startsWith('image/') && !mime.startsWith('video/')) {
    return NextResponse.json({ error: 'Only image and video uploads are allowed.', code: 'validation_failed' }, { status: 415 });
  }
  const kind: 'image' | 'video' = mime.startsWith('video/') ? 'video' : 'image';
  const amountMicros = Math.max(2_000, Math.ceil((bytes.length / GIB) * 10_000));

  return meterPaygCall(req, ctx, { action: 'media_upload_min', amountMicros }, async () => {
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

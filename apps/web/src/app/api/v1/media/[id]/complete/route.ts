import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { unauthorized, verifyApiKey } from '@/lib/apiAuth';
import { meterPaygCall } from '@/lib/apiPaygMeter';
import { s3Target } from '@/lib/s3Env';
import { presign } from '@/lib/r2Sign';
import { deleteObject, finishDirectUpload, objectPath } from '@/lib/directUpload';
import { IMAGE_MAX_BYTES, VIDEO_MAX_BYTES, formatBytes } from '@/lib/mediaLimits';
import { apiTempUploadPath } from '@/lib/apiTempUpload';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Row = { id: string; kind: string; mime_type: string; byte_size: number; expires_at: string; storage_path: string };

/**
 * POST /api/v1/media/{id}/complete
 * Finish an upload-link upload from POST /api/v1/media: checks the file
 * arrived (finishing a multipart upload), then creates the temporary media.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await verifyApiKey(req);
  if (!ctx) return unauthorized();
  if (ctx.rateLimited) return ctx.rateLimited;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: 'Media not found.', code: 'not_found' }, { status: 404 });

  const target = s3Target(process.env);
  if (!target) return NextResponse.json({ error: 'Media storage is not configured.' }, { status: 503 });
  const admin = supabaseAdmin();
  const storagePath = apiTempUploadPath(ctx.workspaceId, id);

  const getUrl = () =>
    presign({
      method: 'GET',
      protocol: target.protocol,
      host: target.host,
      path: objectPath(target, storagePath),
      accessKeyId: target.accessKeyId,
      secretAccessKey: target.secretAccessKey,
      region: target.region,
      expires: 3600,
    });
  const out = (r: Row, status: number) =>
    NextResponse.json(
      { id: r.id, kind: r.kind, mimeType: r.mime_type, bytes: Number(r.byte_size), expiresAt: r.expires_at, url: getUrl() },
      { status },
    );

  // Completing twice returns the same media.
  const { data: existing } = await admin
    .from('api_temp_media')
    .select('id, kind, mime_type, byte_size, expires_at, storage_path')
    .eq('id', id)
    .eq('workspace_id', ctx.workspaceId)
    .maybeSingle();
  if (existing) return out(existing as Row, 200);

  const done = await finishDirectUpload(target, storagePath);
  if (!done.ok) {
    return NextResponse.json(
      { error: done.message, code: done.missing ? 'upload_missing' : 'upload_failed' },
      { status: done.missing ? 409 : 422 },
    );
  }
  const mime = (done.contentType ?? '').split(';')[0].trim().toLowerCase();
  if (!/^(image|video)\//.test(mime)) {
    await deleteObject(target, storagePath);
    return NextResponse.json(
      { error: 'Upload with the Content-Type header from upload.headers (an image or video type).', code: 'validation_failed' },
      { status: 415 },
    );
  }
  const kind: 'image' | 'video' = mime.startsWith('video/') ? 'video' : 'image';
  const cap = kind === 'video' ? VIDEO_MAX_BYTES : IMAGE_MAX_BYTES;
  if (done.size > cap) {
    await deleteObject(target, storagePath);
    return NextResponse.json({ error: `File is larger than ${formatBytes(cap)}.`, code: 'media_too_large' }, { status: 413 });
  }

  return meterPaygCall(req, ctx, 'media_upload', async () => {
    const { data: row, error } = await admin
      .from('api_temp_media')
      .insert({
        id,
        workspace_id: ctx.workspaceId,
        api_key_id: ctx.keyId,
        kind,
        mime_type: mime,
        byte_size: done.size,
        storage_path: storagePath,
      })
      .select('id, kind, mime_type, byte_size, expires_at, storage_path')
      .single();
    if (error || !row) return NextResponse.json({ error: 'Could not save upload metadata.' }, { status: 500 });
    return out(row as Row, 201);
  });
}

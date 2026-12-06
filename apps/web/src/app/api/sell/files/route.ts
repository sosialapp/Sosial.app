import { NextResponse } from 'next/server';
import { getWorkspaceContext } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { getEntitlement } from '@/lib/billing/entitlement';
import { fileRow, finishUpload, partUrls, r2, removeFile, startUpload, uploadProblem } from '@/lib/linkFilesServer';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/sell/files: upload files a link page product delivers to buyers
 * (p201). The browser sends the bytes straight to storage on links signed
 * here.
 *
 *   { action: 'init', name, size, mime? }        → { fileId, mode:'single', url }
 *                                                   | { fileId, mode:'multipart', partSize, totalParts }
 *   { action: 'parts', fileId, partNumbers }     → { urls: [{ partNumber, url }] }
 *   { action: 'complete', fileId, parts? }       → { file: { id, name, size } }
 *   { action: 'remove', fileId }                 → { ok: true }   (an unfinished upload only)
 *
 * A finished file is never deleted here: the published page (and buyers who
 * already paid) may still use it. Taking it off a product only edits the draft.
 */
export async function POST(req: Request) {
  try {
    return await handle(req);
  } catch (e) {
    console.error('[sell/files]', e);
    return NextResponse.json({ error: e instanceof Error && e.message ? e.message : 'Upload failed. Try again.' }, { status: 500 });
  }
}

async function handle(req: Request) {
  const ctx = await getWorkspaceContext();
  if (!ctx) return NextResponse.json({ error: 'Sign in first.' }, { status: 401 });
  const c = r2();
  if (!c) return NextResponse.json({ error: 'File uploads aren’t switched on yet.' }, { status: 503 });
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const admin = supabaseAdmin();
  const ws = ctx.workspace.id;

  if (body.action === 'init') {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const size = typeof body.size === 'number' && Number.isFinite(body.size) ? Math.floor(body.size) : 0;
    if (!name || size <= 0) return NextResponse.json({ error: 'Pick a file to upload.' }, { status: 400 });
    const ent = await getEntitlement(ws).catch(() => null);
    const problem = await uploadProblem(admin, ws, ent?.plan ?? 'free', size);
    if (problem) return NextResponse.json({ error: problem }, { status: 413 });
    const mime = typeof body.mime === 'string' && body.mime ? body.mime : null;
    return NextResponse.json(await startUpload(admin, c, ws, ctx.user.id, name, size, mime));
  }

  const fileId = typeof body.fileId === 'string' ? body.fileId : '';
  if (!/^[0-9a-f-]{36}$/i.test(fileId)) return NextResponse.json({ error: 'Unknown file.' }, { status: 400 });
  const row = await fileRow(admin, ws, fileId);
  if (!row) return NextResponse.json({ error: 'That file is gone.' }, { status: 404 });

  if (body.action === 'parts') {
    const nums = Array.isArray(body.partNumbers) ? body.partNumbers.filter((n): n is number => Number.isInteger(n) && n >= 1 && n <= 10000).slice(0, 50) : [];
    return NextResponse.json({ urls: partUrls(c, row, nums) });
  }
  if (body.action === 'complete') {
    if (row.status === 'ready') return NextResponse.json({ file: { id: row.id, name: row.name, size: Number(row.byte_size) } });
    const parts = Array.isArray(body.parts)
      ? body.parts
          .filter((p): p is { partNumber: number; etag: string } => !!p && typeof p === 'object' && Number.isInteger((p as { partNumber: unknown }).partNumber) && typeof (p as { etag: unknown }).etag === 'string')
          .slice(0, 10000)
      : [];
    if (row.upload_id && !parts.length) return NextResponse.json({ error: 'The upload is missing its parts.' }, { status: 400 });
    await finishUpload(admin, c, row, parts);
    const done = await fileRow(admin, ws, fileId);
    return NextResponse.json({ file: { id: row.id, name: row.name, size: Number(done?.byte_size ?? row.byte_size) } });
  }
  if (body.action === 'remove') {
    if (row.status !== 'uploading') return NextResponse.json({ ok: true });
    await removeFile(admin, c, row);
    return NextResponse.json({ ok: true });
  }
  return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
}

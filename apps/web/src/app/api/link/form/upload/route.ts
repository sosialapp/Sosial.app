import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { FORM_FILE_MAX } from '@/lib/linkForms';
import { liveForm, liveFormStatus, startFormUpload, tooMany } from '@/lib/linkFormsServer';
import { clientIp } from '@/lib/linkPageServer';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/link/form/upload { handle, block, field, name, size, mime? }:
 * a link to upload one file for a file question on a live form (p208).
 * The browser PUTs the bytes straight to storage; the submit route checks
 * the stored size again before it keeps the answer.
 *
 *   200 { key, url }
 */
export async function POST(req: Request) {
  try {
    return await handle(req);
  } catch (e) {
    console.error('[link/form]', e);
    return NextResponse.json({ error: 'This form isn’t taking answers right now. Try again later.' }, { status: 503 });
  }
}

async function handle(req: Request) {
  const body = (await req.json().catch(() => null)) as { handle?: unknown; block?: unknown; field?: unknown; name?: unknown; size?: unknown } | null;
  if (!body) return NextResponse.json({ error: 'Upload failed. Try again.' }, { status: 400 });
  const ip = clientIp(req.headers) ?? 'unknown';
  if (tooMany(`form-upload:${ip}`, 15, 10 * 60_000)) return NextResponse.json({ error: 'Too many uploads just now. Try again in a few minutes.' }, { status: 429 });

  const size = typeof body.size === 'number' && Number.isFinite(body.size) ? Math.floor(body.size) : 0;
  if (size <= 0) return NextResponse.json({ error: 'Pick a file to upload.' }, { status: 400 });
  if (size > FORM_FILE_MAX) return NextResponse.json({ error: 'That file is too big. The limit is 10 MB.' }, { status: 413 });

  const admin = supabaseAdmin();
  const form = await liveForm(admin, body.handle, body.block);
  const field = form?.fields.find((f) => f.id === body.field && f.type === 'file');
  if (!form || !field) return NextResponse.json({ error: 'This form isn’t taking files right now.' }, { status: 404 });
  // Not open yet, closed or full (p308): no uploads either.
  const status = await liveFormStatus(admin, form);
  if (status.state !== 'open') return NextResponse.json({ error: 'This form is no longer accepting responses.', status }, { status: 403 });

  const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : 'file';
  const started = startFormUpload(form.page.workspace_id, form.block.id, name);
  if (!started) return NextResponse.json({ error: 'File uploads aren’t switched on yet.' }, { status: 503 });
  return NextResponse.json(started, { headers: { 'cache-control': 'no-store' } });
}

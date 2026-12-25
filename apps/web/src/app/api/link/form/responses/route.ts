import { NextResponse } from 'next/server';
import { getWorkspaceContext } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { cleanFields, exportName, responsesCsv, responsesXlsx, type FormAnswer } from '@/lib/linkForms';
import { deleteObject, fileAnswers, fileDownloadUrl, formFilePrefix } from '@/lib/linkFormsServer';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIST_MAX = 200;
const CSV_MAX = 5000;

interface Row {
  id: string;
  answers: FormAnswer[];
  country: string | null;
  created_at: string;
}

/**
 * GET /api/link/form/responses?block=<id>[&format=csv|xlsx[&tz=<minutes>]]: a form block's
 * answers, newest first, for members of its workspace (p208). Files come
 * with one-hour download links. CSV and Excel put a column per question;
 * Excel writes Sent in the viewer's time (tz is Date#getTimezoneOffset()).
 *
 * DELETE /api/link/form/responses { id }: remove one response and its files.
 */
export async function GET(req: Request) {
  const ctx = await getWorkspaceContext();
  if (!ctx) return NextResponse.json({ error: 'Sign in first.' }, { status: 401 });
  const q = new URL(req.url).searchParams;
  const blockId = q.get('block') ?? '';
  if (!UUID.test(blockId)) return NextResponse.json({ error: 'Unknown form.' }, { status: 400 });
  const format = q.get('format');
  const csv = format === 'csv' || format === 'xlsx';
  const admin = supabaseAdmin();
  const ws = ctx.workspace.id;

  // ?count=1: only how many there are, for the editor's "12 / 50 responses" (p308).
  if (q.get('count') === '1') {
    const { count } = await admin.from('link_form_responses').select('id', { count: 'exact', head: true }).eq('workspace_id', ws).eq('block_id', blockId);
    return NextResponse.json({ count: count ?? 0 }, { headers: { 'cache-control': 'no-store' } });
  }

  const [{ data, count }, { data: blockRow }] = await Promise.all([
    admin
      .from('link_form_responses')
      .select('id,answers,country,created_at', { count: 'exact' })
      .eq('workspace_id', ws)
      .eq('block_id', blockId)
      .order('created_at', { ascending: false })
      .limit(csv ? CSV_MAX : LIST_MAX),
    admin.from('link_blocks').select('title,data').eq('id', blockId).eq('workspace_id', ws).maybeSingle(),
  ]);
  const rows = (data ?? []) as Row[];
  const fields = cleanFields((blockRow as { data?: { fields?: unknown } } | null)?.data?.fields);

  if (csv) {
    const title = exportName((blockRow as { title?: string } | null)?.title);
    if (format === 'xlsx') {
      const tz = Math.max(-840, Math.min(840, Number(q.get('tz')) || 0));
      return new Response(Buffer.from(responsesXlsx(fields, rows, tz)), {
        headers: {
          'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'content-disposition': `attachment; filename="${title}-responses.xlsx"`,
          'cache-control': 'no-store',
        },
      });
    }
    return new Response(`﻿${responsesCsv(fields, rows)}`, {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="${title}-responses.csv"`,
        'cache-control': 'no-store',
      },
    });
  }

  const responses = rows.map((r) => ({
    id: r.id,
    created_at: r.created_at,
    country: r.country,
    answers: r.answers.map((a) => {
      if (a.type !== 'file' || !a.value || typeof a.value !== 'object' || Array.isArray(a.value)) return a;
      const { key, ...file } = a.value;
      return { ...a, value: { ...file, url: fileDownloadUrl({ key, ...file }) } };
    }),
  }));
  return NextResponse.json({ total: count ?? responses.length, fields, responses }, { headers: { 'cache-control': 'no-store' } });
}

export async function DELETE(req: Request) {
  const ctx = await getWorkspaceContext();
  if (!ctx) return NextResponse.json({ error: 'Sign in first.' }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { id?: unknown };
  const id = typeof body.id === 'string' && UUID.test(body.id) ? body.id : null;
  if (!id) return NextResponse.json({ error: 'Unknown response.' }, { status: 400 });
  const admin = supabaseAdmin();
  const ws = ctx.workspace.id;
  const { data } = await admin.from('link_form_responses').select('id,block_id,answers').eq('id', id).eq('workspace_id', ws).maybeSingle();
  const row = data as { id: string; block_id: string; answers: FormAnswer[] } | null;
  if (!row) return NextResponse.json({ ok: true });
  const { error } = await admin.from('link_form_responses').delete().eq('id', id).eq('workspace_id', ws);
  if (error) return NextResponse.json({ error: 'Couldn’t delete that response.' }, { status: 500 });
  const prefix = formFilePrefix(ws, row.block_id);
  if (prefix) await Promise.all(fileAnswers(row.answers).filter((f) => f.key.startsWith(prefix)).map((f) => deleteObject(f.key)));
  return NextResponse.json({ ok: true });
}

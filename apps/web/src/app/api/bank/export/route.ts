import { supabaseAdmin } from '@/lib/supabase/admin';
import { getWorkspaceContext } from '@/lib/supabase/server';
import { BankError, exportBank } from '@/lib/bankService';

export const dynamic = 'force-dynamic';

/**
 * GET /api/bank/export?bank_id=&folder_id= → the bank (or folder) as a
 * Markdown download, for the signed-in user's current team. Agents use
 * /api/v1/bank/export with an API key instead.
 */
export async function GET(req: Request) {
  const ctx = await getWorkspaceContext();
  if (!ctx) return Response.json({ error: 'Sign in first.' }, { status: 401 });
  const url = new URL(req.url);
  try {
    const r = await exportBank(supabaseAdmin(), ctx.workspace.id, {
      bank_id: url.searchParams.get('bank_id'),
      folder_id: url.searchParams.get('folder_id'),
      include_subfolders: true,
      max_chars: 400_000,
    });
    const name = `${r.bank.name}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'content-bank';
    return new Response(r.markdown, {
      headers: {
        'content-type': 'text/markdown; charset=utf-8',
        'content-disposition': `attachment; filename="${name}-content-bank.md"`,
        'cache-control': 'no-store',
      },
    });
  } catch (e) {
    const status = e instanceof BankError && e.code === 'not_found' ? 404 : 500;
    return Response.json({ error: e instanceof Error ? e.message : 'Export failed.' }, { status });
  }
}

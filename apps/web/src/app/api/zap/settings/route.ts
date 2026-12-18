import { supabaseAdmin } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { requireAutomationAdmin } from '@/lib/automations';
import { zapEnabled } from '@/lib/zap/access';
import { readSetup, setupToRow } from '@/lib/zap/settings';

export const dynamic = 'force-dynamic';

/**
 * PUT the Zap setup (Phase 4): business, FAQ, goal, guardrails and the
 * autonomy grid. Owners and admins of a workspace on the Zap beta only.
 * Pause All has its own RPC (zap_set_paused) so the phone can use it too;
 * this route never changes `paused`.
 */
export async function PUT(req: Request) {
  const caller = await requireAutomationAdmin();
  if ('error' in caller) return caller.error;
  const { ctx } = caller;
  const ws = ctx.workspace.id;
  if (!(await zapEnabled(await createClient(), ws))) {
    return Response.json({ error: 'Zap is not on for this workspace or its plan.' }, { status: 403 });
  }
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') return Response.json({ error: 'Body must be JSON.' }, { status: 400 });

  const admin = supabaseAdmin();
  const { data: chs } = await admin.from('connected_channels').select('id').eq('workspace_id', ws);
  const checked = readSetup(body, new Set((chs ?? []).map((c) => String(c.id))));
  if (!checked.ok) return Response.json({ error: checked.error }, { status: 400 });

  const row = setupToRow(checked.value);
  const { error } = await admin
    .from('zap_settings')
    .upsert({ workspace_id: ws, ...row, updated_at: new Date().toISOString(), updated_by: ctx.user.id }, { onConflict: 'workspace_id' });
  if (error) return Response.json({ error: 'Could not save. Try again.' }, { status: 500 });
  return Response.json({ ok: true, setup: checked.value });
}

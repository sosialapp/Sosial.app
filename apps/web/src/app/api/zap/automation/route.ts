import { supabaseAdmin } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { requireAutomationAdmin } from '@/lib/automations';
import { zapEnabled } from '@/lib/zap/access';
import { draftRules } from '@/lib/zap/ruleDraft';

export const dynamic = 'force-dynamic';
export const maxDuration = 90;

/** Requests a workspace may make a day (each is one AI call). */
const DAILY_REQUESTS = 20;

function bad(message: string, status = 400): Response {
  return Response.json({ error: message }, { status });
}

/**
 * POST { text } → rule cards Zap drafted from plain words (Phase 3). Owners
 * and admins of a workspace on the Zap beta only. Each card is stored as a
 * proposal in zap_actions; no rule is saved or switched on here.
 */
export async function POST(req: Request) {
  const caller = await requireAutomationAdmin();
  if ('error' in caller) return caller.error;
  const ws = caller.ctx.workspace.id;
  if (!(await zapEnabled(await createClient(), ws))) return bad('Zap is not on for this workspace or its plan.', 403);

  const body = (await req.json().catch(() => null)) as { text?: unknown } | null;
  const text = typeof body?.text === 'string' ? body.text.trim().slice(0, 1500) : '';
  if (text.length < 5) return bad('Say what you want Zap to set up.');

  const admin = supabaseAdmin();
  const dayAgo = new Date(Date.now() - 24 * 3600_000).toISOString();
  const { count } = await admin
    .from('zap_runs')
    .select('id', { count: 'exact', head: true })
    .eq('workspace_id', ws)
    .eq('trigger', 'manual')
    .gte('started_at', dayAgo);
  if ((count ?? 0) >= DAILY_REQUESTS) return bad(`That's ${DAILY_REQUESTS} requests today. Try again tomorrow.`, 429);

  const { data: run } = await admin.from('zap_runs').insert({ workspace_id: ws, trigger: 'manual' }).select('id').single();
  const r = await draftRules(ws, text, { runId: run?.id ?? null, source: 'automation' });
  const finish = (patch: Record<string, unknown>) =>
    run ? admin.from('zap_runs').update({ finished_at: new Date().toISOString(), steps: 1, ...patch }).eq('id', run.id) : null;
  if (!r.ok) {
    await finish({ status: 'failed', error: r.error });
    return bad(r.status === 502 ? 'Zap could not draft that right now. Try again in a minute.' : r.error, r.status);
  }
  const { cards, ids, question, dropped } = r;
  await finish({ status: 'done', cost_micros: r.costMicros, summary: { cards: cards.length, dropped, question } });
  return Response.json({ cards, ids, question, dropped });
}

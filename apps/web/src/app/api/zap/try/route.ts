import { supabaseAdmin } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { requireAutomationAdmin } from '@/lib/automations';
import { zapEnabled } from '@/lib/zap/access';
import { readSetup, setupToRow } from '@/lib/zap/settings';
import { readTryReply } from '@/lib/zap/tryIt';

export const dynamic = 'force-dynamic';
export const maxDuration = 90;

/** Manual Zap calls a workspace may make a day (shared with rule drafting). */
const DAILY_REQUESTS = 30;

const bad = (error: string, status = 400) => Response.json({ error }, { status });

/**
 * POST { text, kind: "comment" | "message", setup } → what Zap would answer,
 * using the setup on screen (saved or not), the learned voice and the
 * account's facts. Nothing is stored or sent.
 */
export async function POST(req: Request) {
  const caller = await requireAutomationAdmin();
  if ('error' in caller) return caller.error;
  const ws = caller.ctx.workspace.id;
  if (!(await zapEnabled(await createClient(), ws))) return bad('Zap is not on for this workspace or its plan.', 403);

  const body = (await req.json().catch(() => null)) as { text?: unknown; kind?: unknown; setup?: unknown } | null;
  const text = typeof body?.text === 'string' ? body.text.trim().slice(0, 1000) : '';
  if (text.length < 2) return bad('Type a message a customer might send.');
  const kind = body?.kind === 'message' ? 'message' : 'comment';

  const admin = supabaseAdmin();
  const { data: chs } = await admin.from('connected_channels').select('id').eq('workspace_id', ws);
  const checked = readSetup(body?.setup ?? {}, new Set((chs ?? []).map((c) => String(c.id))));
  if (!checked.ok) return bad(checked.error);
  const row = setupToRow(checked.value);

  const dayAgo = new Date(Date.now() - 24 * 3600_000).toISOString();
  const { count } = await admin
    .from('zap_runs')
    .select('id', { count: 'exact', head: true })
    .eq('workspace_id', ws)
    .eq('trigger', 'manual')
    .gte('started_at', dayAgo);
  if ((count ?? 0) >= DAILY_REQUESTS) return bad(`That's ${DAILY_REQUESTS} tries today. Try again tomorrow.`, 429);

  const [voice, facts, learned] = await Promise.all([
    admin.rpc('zap_voice_for', { p_workspace_id: ws, p_text: text, p_kind: kind, p_limit: 5 }),
    admin.rpc('zap_workspace_facts', { p_workspace_id: ws }),
    admin.from('zap_voice').select('stats').eq('workspace_id', ws).maybeSingle(),
  ]);
  const pageFacts = JSON.stringify(facts.data ?? []).slice(0, 6000);
  const limit = kind === 'comment' ? 500 : 1000;

  const { data: run } = await admin.from('zap_runs').insert({ workspace_id: ws, trigger: 'manual' }).select('id').single();
  let ai: Record<string, unknown> | null = null;
  try {
    const r = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/zap-agent`, {
      method: 'POST',
      headers: {
        apikey: process.env.SUPABASE_SERVICE_ROLE_KEY ?? '',
        Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        task: 'conversation',
        workspace_id: ws,
        request_id: run?.id ?? null,
        kind,
        platform: kind === 'comment' ? 'instagram' : 'facebook',
        author_name: 'Customer',
        text,
        thread: [],
        parent: '',
        limit,
        role: row.role,
        goals: row.goals,
        voice: { ...(voice.data ?? { profile: '', examples: [] }), habits: (learned.data?.stats as { habits?: unknown } | null)?.habits ?? {} },
        page_facts: pageFacts,
      }),
      signal: AbortSignal.timeout(75_000),
    });
    ai = (await r.json().catch(() => null)) as Record<string, unknown> | null;
  } catch {
    ai = null;
  }
  const finish = (patch: Record<string, unknown>) =>
    run ? admin.from('zap_runs').update({ finished_at: new Date().toISOString(), steps: 1, ...patch }).eq('id', run.id) : null;
  if (!ai?.ok) {
    await finish({ status: 'failed', error: String(ai?.error ?? 'The AI could not be reached.').slice(0, 300) });
    return bad('Zap could not answer right now. Try again in a minute.', 502);
  }
  const known = [pageFacts, String(ai.facts_text ?? ''), JSON.stringify(row.role), JSON.stringify(row.goals)].join('\n');
  const out = readTryReply(ai, { known, isPublic: kind === 'comment', limit, bannedWords: checked.value.guardrails.banned_words });
  await finish({ status: out ? 'done' : 'failed', summary: { try: true } });
  if (!out) return bad('Zap gave an answer it could not use. Try again.', 502);
  return Response.json(out);
}

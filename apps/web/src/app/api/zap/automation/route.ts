import { supabaseAdmin } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { requireAutomationAdmin } from '@/lib/automations';
import { zapEnabled } from '@/lib/zap/access';
import { channelInfo, readRuleCards } from '@/lib/zap/ruleCards';
import { providerCanReply, type AutoReplyChannel } from '@/lib/autoReply';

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

  const [chs, rules, voice, facts] = await Promise.all([
    admin.from('connected_channels').select('id,provider,handle,display_name,status').eq('workspace_id', ws).eq('status', 'connected').order('provider'),
    admin.from('auto_reply_rules').select('name,keywords').eq('workspace_id', ws).limit(40),
    admin.from('zap_voice').select('profile').eq('workspace_id', ws).maybeSingle(),
    admin.rpc('zap_workspace_facts', { p_workspace_id: ws }),
  ]);
  const channels = ((chs.data ?? []) as AutoReplyChannel[])
    .filter((c) => c.provider !== 'x' && (providerCanReply('comment', c.provider) || providerCanReply('message', c.provider)))
    .map((c) => ({ ...c, ...channelInfo(c) }));
  if (!channels.length) return bad('Connect a channel that can reply to comments or messages first.');
  const pageFacts = JSON.stringify(facts.data ?? []).slice(0, 6000);

  const { data: run } = await admin.from('zap_runs').insert({ workspace_id: ws, trigger: 'manual' }).select('id').single();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  let ai: { ok?: boolean; result?: unknown; error?: string; model?: string } | null = null;
  try {
    const r = await fetch(`${url}/functions/v1/zap-agent`, {
      method: 'POST',
      headers: { apikey: key ?? '', Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        task: 'rule',
        workspace_id: ws,
        text,
        channels: channels.map(({ label, comments, messages, dm_commenter }) => ({ label, comments, messages, dm_commenter })),
        existing: (rules.data ?? []).map((r) => `${r.name}: ${(r.keywords as string[] | null)?.join(', ') ?? ''}`),
        page_facts: pageFacts,
        voice: { profile: voice.data?.profile ?? '', examples: [] },
      }),
      signal: AbortSignal.timeout(75_000),
    });
    ai = await r.json().catch(() => null);
  } catch {
    ai = null;
  }
  const finish = (patch: Record<string, unknown>) =>
    run ? admin.from('zap_runs').update({ finished_at: new Date().toISOString(), steps: 1, ...patch }).eq('id', run.id) : null;
  if (!ai?.ok) {
    await finish({ status: 'failed', error: String(ai?.error ?? 'The AI could not be reached.').slice(0, 300) });
    return bad('Zap could not draft that right now. Try again in a minute.', 502);
  }

  const { cards, question, dropped } = readRuleCards(ai.result, channels, `${text}\n${pageFacts}`);
  if (cards.length) {
    await admin.from('zap_actions').insert(
      cards.map((c) => ({
        workspace_id: ws,
        run_id: run?.id ?? null,
        skill: 'automation',
        kind: 'rule',
        channel_id: c.rule.channel_id,
        status: 'proposed',
        reason: text.slice(0, 300),
        payload: { rule: c.rule, channel_label: c.channel_label, request: text, mode: 'suggest', model: ai?.model ?? null },
      })),
    );
  }
  await finish({ status: 'done', summary: { cards: cards.length, dropped, question } });
  return Response.json({ cards, question, dropped });
}

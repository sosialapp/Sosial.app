import type { SupabaseClient } from '@supabase/supabase-js';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { requireAutomationAdmin, requireAutomationMember } from '@/lib/automations';
import { RULE_COLUMNS, validateRuleInput, type AutoReplyRule, type RuleInput } from '@/lib/autoReply';
import { zapEnabled } from '@/lib/zap/access';
import { zapChatCaller } from '@/lib/zap/chatServer';
import { FEED_KINDS, ZAP_ACTION_COLUMNS, friendlyError, type ZapActionRow } from '@/lib/zap/feed';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bad = (error: string, status = 400) => Response.json({ error }, { status });

/** Waiting proposals (all of them) and the last 7 days of decisions. */
export async function GET() {
  const caller = await requireAutomationMember();
  if ('error' in caller) return caller.error;
  const ws = caller.ctx.workspace.id;
  const sb = await createClient();
  if (!(await zapEnabled(sb, ws))) return bad('Zap is not on for this workspace or its plan.', 403);
  const weekAgo = new Date(Date.now() - 7 * 24 * 3600_000).toISOString();
  const [waiting, recent] = await Promise.all([
    sb.from('zap_actions').select(ZAP_ACTION_COLUMNS).eq('workspace_id', ws).eq('status', 'proposed')
      .in('kind', [...FEED_KINDS]).order('created_at').limit(200),
    sb.from('zap_actions').select(ZAP_ACTION_COLUMNS).eq('workspace_id', ws).not('status', 'in', '(proposed,thinking)')
      .in('kind', [...FEED_KINDS]).gte('created_at', weekAgo).order('created_at', { ascending: false }).limit(100),
  ]);
  if (waiting.error || recent.error) return bad('Could not load Zap activity.', 500);
  return Response.json({ actions: [...(waiting.data ?? []), ...(recent.data ?? [])] });
}

/**
 * POST one decision:
 *   { id, do: "approve" | "dismiss" | "undo", text?, when?, captions? }
 *   { id, do: "approve", rule?, live? }  a rule card: rule = as edited on
 *                            screen, live = switched on now instead of a test
 *   { do: "approve_all" }    every waiting reply and DM, and posts still ahead
 *   { do: "pause", paused }  Pause All
 *   { id, do: "deal", on, amount?, currency? }  mark a conversation as a deal (p303)
 * Everything but saving a rule runs as the signed-in person through the p300
 * RPCs, which check owner/admin and the Zap beta themselves.
 * The phone app calls this to save a rule card, with its session token
 * (Authorization: Bearer) and workspace_id, like the Zap chat.
 */
export async function POST(req: Request) {
  const phone = req.headers.has('authorization');
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  let ws: string;
  let userId: string;
  let sb: SupabaseClient;
  if (phone) {
    const caller = await zapChatCaller(req, typeof body?.workspace_id === 'string' ? body.workspace_id : null);
    if ('error' in caller) return caller.error;
    ({ ws, userId, sb } = caller);
  } else {
    const caller = await requireAutomationAdmin();
    if ('error' in caller) return caller.error;
    ws = caller.ctx.workspace.id;
    userId = caller.ctx.user.id;
    sb = await createClient();
  }
  if (!body) return bad('Body must be JSON.');

  if (body.do === 'approve_all') {
    const { data, error } = await sb.rpc('zap_approve_all', { p_workspace_id: ws });
    if (error) return bad(friendlyError(error.message));
    return Response.json(data);
  }
  if (body.do === 'pause') {
    const { data, error } = await sb.rpc('zap_set_paused', { p_workspace_id: ws, p_paused: body.paused !== false });
    if (error) return bad(friendlyError(error.message));
    return Response.json({ paused: data });
  }

  if (body.do === 'deal') {
    const dealId = typeof body.id === 'string' && UUID.test(body.id) ? body.id : '';
    if (!dealId) return bad('Send the id of the conversation.');
    const amount = body.amount === null || body.amount === undefined || body.amount === '' ? null : Number(body.amount);
    if (amount !== null && !Number.isFinite(amount)) return bad('That amount is not a number.');
    const currency = typeof body.currency === 'string' ? body.currency.trim().slice(0, 3).toUpperCase() : null;
    const { data, error } = await sb.rpc('zap_mark_deal', {
      p_action: dealId,
      p_on: body.on !== false,
      p_amount: amount,
      p_currency: amount === null ? null : currency,
    });
    if (error) return bad(friendlyError(error.message));
    return Response.json(data);
  }

  const id = typeof body.id === 'string' && UUID.test(body.id) ? body.id : '';
  const choice = body.do === 'approve' || body.do === 'dismiss' || body.do === 'undo' ? body.do : null;
  if (!id || !choice) return bad('Send id and do (approve, dismiss or undo).');

  const admin = supabaseAdmin();
  const { data: row } = await admin.from('zap_actions').select(ZAP_ACTION_COLUMNS).eq('id', id).eq('workspace_id', ws).maybeSingle();
  const action = row as unknown as ZapActionRow | null;
  if (!action) return bad('Not found. Refresh the page.', 404);

  if (action.kind === 'rule' && choice === 'approve') {
    const edited = body.rule && typeof body.rule === 'object' && !Array.isArray(body.rule) ? (body.rule as RuleInput) : null;
    return saveRule(sb, action, ws, userId, edited, body.live === true);
  }

  let when: string | null = null;
  if (typeof body.when === 'string' && body.when) {
    const t = Date.parse(body.when);
    if (!Number.isFinite(t)) return bad('That time is not valid.');
    when = new Date(t).toISOString();
  }
  const captions =
    body.captions && typeof body.captions === 'object' && !Array.isArray(body.captions)
      ? Object.fromEntries(
          Object.entries(body.captions as Record<string, unknown>)
            .filter(([, v]) => typeof v === 'string')
            .map(([k, v]) => [k.slice(0, 40), String(v).slice(0, 5000)]),
        )
      : null;
  const { data, error } = await sb.rpc('zap_decide', {
    p_action: id,
    p_do: choice,
    p_text: typeof body.text === 'string' ? body.text.slice(0, 5000) : null,
    p_when: when,
    p_captions: captions,
  });
  if (error) return bad(friendlyError(error.message), 409);
  return Response.json(data);
}

/**
 * A rule card: saved like a rule made by hand (checked again). A test (dry
 * run) unless the person looked at it, tried it and pressed Turn on.
 */
async function saveRule(sb: SupabaseClient, action: ZapActionRow, ws: string, userId: string, edited: RuleInput | null, live: boolean): Promise<Response> {
  if (action.status !== 'proposed') return bad(`This is already ${action.status}.`, 409);
  if (!(await zapEnabled(sb, ws))) return bad('Zap is not on for this workspace or its plan.', 403);
  const parsed = validateRuleInput(edited ?? ((action.payload?.rule ?? {}) as RuleInput));
  if (!parsed.ok) return bad(parsed.error);
  const admin = supabaseAdmin();
  if (parsed.value.channel_id) {
    const { data: ch } = await admin.from('connected_channels').select('id').eq('id', parsed.value.channel_id).eq('workspace_id', ws).maybeSingle();
    if (!ch) return bad('That channel is not part of this workspace any more.');
  }
  // Claim first, so two clicks can't save two rules.
  const now = new Date().toISOString();
  const { data: claimed } = await admin
    .from('zap_actions')
    .update({ status: 'approved', decided_by: userId, decided_at: now })
    .eq('id', action.id)
    .eq('status', 'proposed')
    .select('id')
    .maybeSingle();
  if (!claimed) return bad('Someone else already handled this.', 409);
  const { data, error } = await admin
    .from('auto_reply_rules')
    .insert({ ...parsed.value, enabled: true, dry_run: !live, workspace_id: ws, created_by: userId })
    .select(RULE_COLUMNS)
    .single();
  if (error || !data) {
    await admin.from('zap_actions').update({ status: 'proposed', decided_by: null, decided_at: null }).eq('id', action.id);
    return bad('Could not save the rule. Try again.', 500);
  }
  const rule = data as unknown as AutoReplyRule;
  await admin
    .from('zap_actions')
    .update({ status: 'done', done_at: now, result: { ...(action.result ?? {}), rule_id: rule.id } })
    .eq('id', action.id);
  return Response.json({ ok: true, status: 'done', rule_id: rule.id, rule });
}

import 'server-only';
import { createClient as createSupabase, type SupabaseClient } from '@supabase/supabase-js';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { createClient, getWorkspaceContext } from '@/lib/supabase/server';
import { isAutomationAdmin } from '@/lib/automations';
import { channelLabel, type AutoReplyChannel } from '@/lib/autoReply';
import { zapEnabled } from '@/lib/zap/access';
import { FEED_KINDS, ZAP_ACTION_COLUMNS } from '@/lib/zap/feed';
import { setupFromRow } from '@/lib/zap/settings';
import { draftRules } from '@/lib/zap/ruleDraft';
import type { RuleCard } from '@/lib/zap/ruleCards';
import { stepText, thenSteps } from '@/lib/flow/model';
import {
  CHAT_DAILY_MESSAGES, CHAT_MAX_ROUNDS, type ChatCard, type ChatEvent, type ChatMessageRow, type ChatTool, chatTitle, historyText, isReadTool,
  mondayOf, readChatReply, settleTurn, todayIn,
} from '@/lib/zap/chat';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bad = (error: string, status = 400) => ({ error: Response.json({ error }, { status }) });

export interface ZapChatCaller { sb: SupabaseClient; userId: string; ws: string }

/**
 * Who is asking. The web sends its cookies; the phone app sends its session
 * token (Authorization: Bearer) and the workspace id. Owners and admins of a
 * workspace where Zap is on only (Ultimate, p305).
 */
export async function zapChatCaller(req: Request, workspaceId?: string | null): Promise<ZapChatCaller | { error: Response }> {
  const token = /^Bearer\s+(.+)$/i.exec(req.headers.get('authorization') ?? '')?.[1];
  let sb: SupabaseClient;
  let userId: string;
  let ws: string;
  let role: string;
  if (token) {
    sb = createSupabase(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data } = await sb.auth.getUser(token);
    if (!data.user) return bad('Sign in again.', 401);
    if (!workspaceId || !UUID.test(workspaceId)) return bad('Which workspace?');
    const { data: m } = await supabaseAdmin()
      .from('workspace_members').select('role').eq('workspace_id', workspaceId).eq('user_id', data.user.id).maybeSingle();
    if (!m) return bad('Not a member of this workspace.', 403);
    userId = data.user.id;
    ws = workspaceId;
    role = String(m.role);
  } else {
    const ctx = await getWorkspaceContext();
    if (!ctx) return bad('Sign in first.', 401);
    sb = await createClient();
    userId = ctx.user.id;
    ws = ctx.workspace.id;
    role = ctx.workspace.role;
  }
  if (!isAutomationAdmin(role)) return bad('Only workspace owners and admins can talk to Zap.', 403);
  if (!(await zapEnabled(sb, ws))) return bad('Zap is not on for this workspace or its plan.', 403);
  return { sb, userId, ws };
}

/* ------------------------------------------------------------------ tools --- */

interface ToolCtx {
  ws: string;
  tz: string;
  channels: (AutoReplyChannel & { status: string })[];
  label: (id: string | null | undefined) => string;
  runId: string | null;
  messageId: string;
  cost: { micros: number };
}

const fmtTime = (iso: string, tz: string) => {
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone: tz || 'UTC', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
  } catch {
    return iso;
  }
};
const clip = (v: unknown, n: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');

/** Runs one tool. Reads return data for Zap; actions return cards (never a change). */
async function runTool(t: ChatTool, c: ToolCtx): Promise<{ result: string; cards: ChatCard[]; ask?: string }> {
  const admin = supabaseAdmin();
  switch (t.name) {
    case 'week_stats': {
      const monday = mondayOf(todayIn(c.tz));
      const start = t.args.week === 'last' ? mondayOf(new Date(Date.parse(`${monday}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)) : monday;
      const { data, error } = await admin.rpc('zap_week_stats', { p_workspace_id: c.ws, p_week_start: start });
      if (error) return { result: 'Could not read the numbers right now.', cards: [] };
      const note = t.args.week === 'this' ? 'This week so far (it is not over yet).' : 'Last full week.';
      const yt = (data as { youtube?: unknown[] } | null)?.youtube?.length ? ' The youtube list is each YouTube channel on its own: never add those numbers to other networks or to each other, and never make a rate from them.' : '';
      return { result: `${note} Week starting ${start}.${yt}\n${JSON.stringify(data)}`, cards: [] };
    }
    case 'waiting': {
      const { data } = await admin.from('zap_actions').select(ZAP_ACTION_COLUMNS).eq('workspace_id', c.ws).eq('status', 'proposed')
        .in('kind', [...FEED_KINDS]).order('created_at', { ascending: false }).limit(20);
      const rows = (data ?? []) as unknown as { id: string; kind: string; channel_id: string | null; intent: string | null; payload: Record<string, unknown> }[];
      if (!rows.length) return { result: 'Nothing is waiting.', cards: [] };
      const lines = rows.map((r) => {
        const p = r.payload ?? {};
        if (r.kind === 'post') return `post draft: ${clip(p.topic, 80)} for ${fmtTime(String(p.scheduled_at ?? ''), c.tz)}`;
        if (r.kind === 'rule') return `auto-reply rule draft: ${clip((p.rule as Record<string, unknown> | undefined)?.name, 80)}`;
        return `${r.kind === 'dm' ? 'message' : r.kind === 'handover' ? 'needs you' : 'comment'} from ${clip(p.author_name, 40) || 'someone'} on ${c.label(r.channel_id)}${r.intent ? ` (${r.intent})` : ''}: "${clip(p.target_preview, 120)}"`;
      });
      return { result: `${rows.length} waiting (shown as cards):\n${lines.join('\n')}`, cards: [{ type: 'actions', ids: rows.slice(0, 8).map((r) => r.id) }] };
    }
    case 'schedule': {
      const until = new Date(Date.now() + t.args.days * 86_400_000).toISOString();
      const { data } = await admin.from('posts').select('title,body,scheduled_at,status,post_targets(provider)').eq('workspace_id', c.ws)
        .in('status', ['approval', 'queued', 'publishing']).gte('scheduled_at', new Date().toISOString()).lte('scheduled_at', until)
        .order('scheduled_at').limit(30);
      const rows = (data ?? []) as { title: string | null; body: string | null; scheduled_at: string; status: string; post_targets: { provider: string }[] | null }[];
      if (!rows.length) return { result: `Nothing scheduled in the next ${t.args.days} days.`, cards: [] };
      return {
        result: rows.map((p) => `${fmtTime(p.scheduled_at, c.tz)} on ${[...new Set((p.post_targets ?? []).map((x) => x.provider))].join(', ') || 'no network'}${p.status === 'approval' ? ' (waiting for approval)' : ''}: ${clip(p.title || p.body, 120)}`).join('\n'),
        cards: [],
      };
    }
    case 'rules': {
      const { data } = await admin.from('auto_reply_rules')
        .select('name,enabled,dry_run,scope,channel_id,keywords,comment_action,reply_text,dm_text').eq('workspace_id', c.ws).order('priority', { ascending: false }).limit(40);
      const rows = (data ?? []) as { name: string; enabled: boolean; dry_run: boolean; scope: string; channel_id: string | null; keywords: string[]; comment_action: string; reply_text: string; dm_text: string | null }[];
      if (!rows.length) return { result: 'No auto-reply rules yet. Anything no rule answers goes to Zap.', cards: [] };
      return {
        result: rows.map((r) => `"${r.name}" (${r.enabled ? (r.dry_run ? 'test mode' : 'live') : 'off'}) on ${r.channel_id ? c.label(r.channel_id) : 'all channels'}, ${r.scope}, when it contains: ${(r.keywords ?? []).join(', ') || 'anything'} → ${r.comment_action === 'dm' ? 'DM' : r.comment_action === 'both' ? 'reply and DM' : 'reply'}: "${clip(r.reply_text, 120)}"${r.dm_text ? ` / DM: "${clip(r.dm_text, 120)}"` : ''}`).join('\n'),
        cards: [],
      };
    }
    case 'settings': {
      const { data } = await admin.from('zap_settings').select('enabled,paused,role,goals,guardrails,autonomy').eq('workspace_id', c.ws).maybeSingle();
      const s = setupFromRow(data);
      const lvl = (v: string | undefined) => (v === 'auto' ? 'Autopilot' : v === 'off' ? 'Off' : v === 'approve' ? 'Ask me' : 'same as default');
      const per = c.channels.map((ch) => `${c.label(ch.id)}: replies ${lvl(s.autonomy.conversations[ch.id])}, posts ${lvl(s.autonomy.posting[ch.id])}`);
      return {
        result: [
          `Zap is ${s.enabled ? 'on' : 'off'}${data?.paused ? ' but paused' : ''}. Goal: ${s.goals.main}, ${s.goals.posts_per_week} posts a week. Weekly report email: ${s.goals.report_email ? 'on' : 'off'}.`,
          `Default: replies ${lvl(s.autonomy.conversations['*'])}, posts ${lvl(s.autonomy.posting['*'])}.`,
          ...per,
          `FAQ answers saved: ${s.role.faq.length}.`,
        ].join('\n'),
        cards: [],
      };
    }
    case 'draft_rule': {
      const r = await draftRules(c.ws, t.args.request, { runId: c.runId, source: 'chat', chatMessageId: c.messageId });
      if (!r.ok) return { result: `Could not draft it: ${r.error}`, cards: [] };
      c.cost.micros += r.costMicros;
      if (!r.ids.length) return { result: r.question ? `Need to ask first: ${r.question}` : `No flow could be made from that. ${r.dropped.join(' ')}`.trim(), cards: [], ask: r.question || undefined };
      return {
        result: `${r.ids.length} flow(s) drawn, ready to look at and turn on: ${r.cards.map((x) => `"${x.rule.name}" on ${x.channel_label}`).join('; ')}${r.question ? `. Also ask: ${r.question}` : ''}`,
        cards: [{ type: 'actions', ids: r.ids }],
        ask: r.question || undefined,
      };
    }
    case 'draft_posts': {
      const { data: s } = await admin.from('zap_settings').select('enabled,paused').eq('workspace_id', c.ws).maybeSingle();
      if (!s?.enabled) return { result: 'Zap is switched off in Setup, so it cannot draft posts. Switch it on first.', cards: [] };
      if (s.paused) return { result: 'Zap is paused, so it cannot draft posts. Resume it first.', cards: [] };
      const { error } = await admin.from('job_queue').insert({
        kind: 'zap_chat_post',
        payload: { workspace_id: c.ws, brief: t.args.brief, count: t.args.count, start: t.args.start, message_id: c.messageId },
        idempotency_key: `zap_chat_post:${c.messageId}`,
      });
      if (error) return { result: 'Could not start the drafts.', cards: [] };
      return { result: `Zap is drafting ${t.args.count} post(s) now. They appear as cards here in about a minute, to schedule or change.`, cards: [{ type: 'posts', count: t.args.count, brief: t.args.brief }] };
    }
    case 'set_autonomy': {
      const ch = t.args.channel === '*' ? null : c.channels.find((x) => x.id === t.args.channel);
      if (t.args.channel !== '*' && !ch) return { result: 'That channel is not connected here. Use a channel id from ACCOUNT or "all".', cards: [] };
      return {
        result: 'A card to apply this change is ready.',
        cards: [{ type: 'setting', skill: t.args.skill, channel: t.args.channel, channel_label: ch ? c.label(ch.id) : 'Every channel (default)', level: t.args.level }],
      };
    }
    case 'pause':
      return { result: `A card to ${t.args.paused ? 'pause' : 'resume'} Zap is ready.`, cards: [{ type: 'pause', paused: t.args.paused }] };
    case 'show_flows':
      return { result: 'The canvas with the auto-reply flows is ready to open.', cards: [{ type: 'flows' }] };
  }
}

/* ------------------------------------------------------------------- turn --- */

async function askZap(body: Record<string, unknown>): Promise<{ ok?: boolean; reply?: unknown; error?: string; prompt_chars?: number; byo?: boolean } | null> {
  try {
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const r = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/zap-agent`, {
      method: 'POST',
      headers: { apikey: key ?? '', Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ task: 'chat', ...body }),
      signal: AbortSignal.timeout(50_000),
    });
    return await r.json().catch(() => null);
  } catch {
    return null;
  }
}

export type ChatTurnResult = { ok: true; chatId: string; user: ChatMessageRow; zap: ChatMessageRow } | { ok: false; status: number; error: string };

/** The flows Zap drew earlier in this chat that nobody decided on yet, so "make it shorter" has something to change. */
async function openFlows(ws: string, messageIds: string[]): Promise<string> {
  if (!messageIds.length) return '';
  const { data } = await supabaseAdmin().from('zap_actions').select('payload').eq('workspace_id', ws).eq('kind', 'rule').eq('status', 'proposed')
    .in('payload->>chat_message_id', messageIds).order('created_at', { ascending: false }).limit(4);
  return ((data ?? []) as { payload: Partial<RuleCard> | null }[]).flatMap(({ payload: p }) => {
    if (!p?.rule) return [];
    const rule = p.rule;
    const says = thenSteps(rule).map((s) => `${s === 'dm' ? 'private message' : 'reply'} "${clip(stepText(rule, s).text, 400)}"`).join(' and ');
    const where = p.posts === 'latest' ? ', newest post only' : p.posts === 'choose' ? ', on posts the owner picks' : '';
    return [`- "${clip(rule.name, 80)}" on ${p.channel_label ?? 'a channel'} (${rule.scope}${where}), words: ${rule.keywords.join(', ')} → ${says}`];
  }).join('\n');
}

/** One message from the owner → Zap's answer, both stored. `tell` hears each step as it starts. */
export async function chatTurn(caller: ZapChatCaller, chatIdIn: string | null, textIn: string, tell: (e: ChatEvent) => void = () => {}): Promise<ChatTurnResult> {
  const { ws, userId } = caller;
  const admin = supabaseAdmin();
  const text = textIn.replace(/\r\n/g, '\n').trim().slice(0, 4000);
  if (!text) return { ok: false, status: 400, error: 'Type a message.' };

  const dayAgo = new Date(Date.now() - 86_400_000).toISOString();
  const known = chatIdIn && UUID.test(chatIdIn) ? chatIdIn : null;
  const [{ count }, chat, { data: chs }, { data: settings }, tz] = await Promise.all([
    admin.from('zap_chat_messages').select('id', { count: 'exact', head: true }).eq('workspace_id', ws).eq('role', 'user').gte('created_at', dayAgo),
    known ? admin.from('zap_chats').select('id').eq('id', known).eq('workspace_id', ws).eq('user_id', userId).maybeSingle() : null,
    admin.from('connected_channels').select('id,provider,handle,display_name,status').eq('workspace_id', ws).eq('status', 'connected').order('provider'),
    admin.from('zap_settings').select('enabled,paused,role,goals').eq('workspace_id', ws).maybeSingle(),
    admin.rpc('zap_timezone', { p_workspace_id: ws }).then((r) => String(r.data ?? 'UTC')),
  ]);
  if ((count ?? 0) >= CHAT_DAILY_MESSAGES) return { ok: false, status: 429, error: `That's ${CHAT_DAILY_MESSAGES} messages to Zap today. Try again tomorrow.` };

  let chatId = chat?.data ? known : null;
  if (!chatId) {
    const { data, error } = await admin.from('zap_chats').insert({ workspace_id: ws, user_id: userId, title: chatTitle(text) }).select('id').single();
    if (error || !data) return { ok: false, status: 500, error: 'Could not start the chat.' };
    chatId = String(data.id);
  }
  const [{ data: userMsg }, { data: before }] = await Promise.all([
    admin.from('zap_chat_messages').insert({ chat_id: chatId, workspace_id: ws, role: 'user', text }).select('id,chat_id,role,text,cards,created_at').single(),
    admin.from('zap_chat_messages').select('id,role,text,cards').eq('chat_id', chatId).order('created_at', { ascending: false }).limit(16),
  ]);
  if (userMsg) tell({ t: 'start', chat_id: chatId, user: userMsg as ChatMessageRow });
  // Read side by side with the insert, so the new message may or may not be in it.
  const past = ((before ?? []) as Pick<ChatMessageRow, 'id' | 'role' | 'text' | 'cards'>[]).filter((m) => m.id !== userMsg?.id).reverse();
  const flows = await openFlows(ws, past.filter((m) => m.role === 'zap').map((m) => m.id));
  // WhatsApp is not a place to post, and Zap does not answer there yet.
  const channels = ((chs ?? []) as (AutoReplyChannel & { status: string })[]).filter((c) => c.provider !== 'whatsapp');
  const byId = new Map(channels.map((ch) => [ch.id, ch]));
  const label = (id: string | null | undefined) => {
    const ch = id ? byId.get(id) : undefined;
    return ch ? channelLabel(ch) : 'all channels';
  };
  const setup = setupFromRow(settings);
  const context = [
    `Business: ${setup.role.business_type || 'not set'}. ${setup.role.about}`.slice(0, 1200),
    `Sells: ${setup.role.sells ? 'yes' : 'no'}. Goal: ${setup.goals.main}. Posts a week: ${setup.goals.posts_per_week}. Timezone: ${tz}.`,
    `Zap is ${setup.enabled ? 'on' : 'off'}${settings?.paused ? ' and paused' : ''}.`,
    `Channels (id: name):\n${channels.map((ch) => `${ch.id}: ${channelLabel(ch)}`).join('\n') || 'none connected'}`,
    ...(flows ? [`FLOWS IN THIS CHAT (drawn, not on yet):\n${flows}`] : []),
  ].join('\n');
  const history = [...past.map((m) => ({ role: m.role, text: historyText(m) })), { role: 'user' as const, text }];
  const today = new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date());

  const zapId = crypto.randomUUID();
  const { data: run } = await admin.from('zap_runs').insert({ workspace_id: ws, trigger: 'chat' }).select('id').single();
  const cost = { micros: 0 };
  const ctx: ToolCtx = { ws, tz, channels, label, runId: run?.id ?? null, messageId: zapId, cost };
  const results: { name: string; result: string }[] = [];
  const cards: ChatCard[] = [];
  const done = new Set<string>();
  let say = '';
  let steps = 0;
  let failed = '';

  for (let round = 0; round < CHAT_MAX_ROUNDS; round++) {
    if (round) tell({ t: 'step', name: 'think' });
    const res = await askZap({ workspace_id: ws, context, history, results, today });
    steps++;
    if (!res?.ok) {
      failed = String(res?.error ?? 'The AI could not be reached.');
      break;
    }
    if (!res.byo) cost.micros += Math.ceil(((Number(res.prompt_chars) || 4000) / 4) * 0.1 + (JSON.stringify(res.reply ?? {}).length / 4) * 0.5);
    const r = readChatReply(res.reply);
    const fresh = r.tools.filter((t) => !done.has(JSON.stringify(t)));
    const last = round === CHAT_MAX_ROUNDS - 1;
    if (!fresh.length || last) {
      say = r.say;
      break;
    }
    // Side by side: each one only reads, or prepares its own card.
    const outs = await Promise.all(fresh.map(async (t) => {
      done.add(JSON.stringify(t));
      tell({ t: 'step', name: t.name });
      const out: { result: string; cards: ChatCard[]; ask?: string } = await runTool(t, ctx).catch(() => ({ result: 'That did not work right now.', cards: [] }));
      return { ...out, name: t.name, read: isReadTool(t) };
    }));
    for (const out of outs) {
      results.push({ name: out.name, result: out.result });
      cards.push(...out.cards);
    }
    const settled = settleTurn(r.say, outs.map((o) => ({ read: o.read, cards: o.cards.length, ask: o.ask })));
    if (settled) {
      say = settled;
      break;
    }
  }
  if (!say) say = failed ? 'Sorry, I could not answer that right now. Try again in a minute.' : cards.length ? 'Here you go.' : 'Sorry, I could not work that out. Could you say it another way?';

  const { data: zapMsg } = await admin.from('zap_chat_messages')
    .insert({ id: zapId, chat_id: chatId, workspace_id: ws, role: 'zap', text: say.slice(0, 8000), cards })
    .select('id,chat_id,role,text,cards,created_at').single();
  await admin.from('zap_chats').update({ updated_at: new Date().toISOString() }).eq('id', chatId);
  if (run) {
    await admin.from('zap_runs').update({
      finished_at: new Date().toISOString(), steps, cost_micros: cost.micros,
      status: failed ? 'failed' : 'done', error: failed ? failed.slice(0, 300) : null,
    }).eq('id', run.id);
  }
  if (!userMsg || !zapMsg) return { ok: false, status: 500, error: 'Could not save the chat.' };
  return { ok: true, chatId, user: userMsg as ChatMessageRow, zap: zapMsg as ChatMessageRow };
}

/** zap_actions rows the cards of these messages point to (incl. posts still being drafted). */
export async function cardActions(sb: SupabaseClient, ws: string, messages: ChatMessageRow[]): Promise<Record<string, unknown>[]> {
  const ids = [...new Set(messages.flatMap((m) => (m.cards ?? []).flatMap((c) => (c.type === 'actions' ? c.ids : []))))];
  const postMsgs = messages.filter((m) => (m.cards ?? []).some((c) => c.type === 'posts')).map((m) => m.id);
  const out: Record<string, unknown>[] = [];
  if (ids.length) {
    const { data } = await sb.from('zap_actions').select(ZAP_ACTION_COLUMNS).eq('workspace_id', ws).in('id', ids.slice(0, 200));
    out.push(...((data ?? []) as unknown as Record<string, unknown>[]));
  }
  if (postMsgs.length) {
    const { data } = await sb.from('zap_actions').select(ZAP_ACTION_COLUMNS).eq('workspace_id', ws).eq('kind', 'post')
      .in('payload->>chat_message_id', postMsgs.slice(0, 100));
    out.push(...((data ?? []) as unknown as Record<string, unknown>[]));
  }
  return out;
}

/**
 * Zap engine, suggest only (docs/zap-plan.md, Phases 2 and 3; migrations p264,
 * p265, p299).
 *
 * Conversations: the auto_reply job calls handleUnmatched() for a comment or
 * DM that no keyword rule answered. When Zap is on for the workspace (beta
 * list, enabled, not paused, conversations not off for this channel) Zap
 * handles it instead of the inbox copilot, so a message never gets two AI
 * calls; otherwise the copilot runs exactly as before.
 *
 * The daily job (handleZapDaily) learns how the account writes once a week and
 * drafts posts for empty calendar days.
 *
 * Every Zap decision becomes a row in zap_actions. A person approves it on the
 * Zap page, or autopilot does when the owner chose it for that skill and
 * channel. Either way the send goes through SQL (p300: zap_auto_send,
 * zap_auto_post, zap_decide), which queues the same reply / DM jobs and
 * scheduled posts the rest of Sosial uses; this file never writes a job or a
 * post itself. zapSendAllowed() re-checks every reply right before it goes
 * out.
 *
 * Order for one message: gate -> guardrails -> claim the target (unique, so a
 * retried job never proposes twice) -> charge the monthly allowance -> ask
 * zap-agent -> check the answer -> store the proposal. An AI failure refunds
 * the allowance. Nothing here throws into the auto_reply job.
 */
import type { Job } from './db';
import { callFunction, callRpc, rest } from './db';
import { env } from './env';
import { restPatch } from './rest';
import { debug, info, warn } from './logger';
import { handleAiReply, ageMinutes, loadParent, loadThread } from './aiReply';
import {
  humanAlreadyReplied,
  isSomeoneElsesThread,
  looksLikeOurReply,
  providerCanReply,
  replyLimit,
  type TargetContext,
} from './autoReply';
import {
  autoDelaySeconds,
  autonomyFor,
  estimateCost,
  readDecision,
  readGuardrails,
  usageFor,
  zapBlock,
  zapSendCheck,
} from './zapGuard';
import {
  POST_NETWORKS,
  bestSlot,
  factProblem,
  factsText,
  hasLink,
  maskPersonal,
  measuredLines,
  pickExamples,
  postSamples,
  postsPerWeek,
  readPost,
  spellingSamples,
  trackable,
  withoutZapPosts,
  type HourCell,
  type VoiceSources,
} from './zapSkills';
import { zapPreview } from './zapPreview';
import { chatPostDays } from './zapChat';
import { derive, readReview, reviewInput, type Review, type WeekStats } from './zapReport';

export interface ZapWorkerSettings {
  workspace_id: string;
  autonomy: unknown;
  guardrails: unknown;
  goals: unknown;
  role: unknown;
  plan: string;
}

interface ZapAgentReply {
  ok: boolean;
  action?: unknown;
  reply?: unknown;
  reason?: unknown;
  intent?: unknown;
  model?: string;
  byo?: boolean;
  prompt_chars?: number;
  /** Content bank facts the AI saw, for the price and link check. */
  facts_text?: string;
  /** voice task */
  profile?: string;
  /** How the owner really spells (supabase/functions/_shared/spelling.ts). */
  habits?: Record<string, unknown>;
  /** post task */
  post?: unknown;
  /** review task (weekly report) */
  review?: unknown;
  error?: string;
}

interface Voice {
  profile: string;
  examples: { source: string; asked: string; said: string }[];
  /** How the owner really spells; zap-agent writes that way. */
  habits?: Record<string, unknown>;
  /** network → the owner's own posts there (post drafts). */
  samples?: Record<string, string[]>;
}

interface ConsumeResult {
  ok: boolean;
  idempotent?: boolean;
  status?: number;
  message?: string;
}

const q = (v: string) => encodeURIComponent(v);
const SITE = env('WORKER_SITE_URL', 'http://localhost:3000').replace(/\/+$/, '');
const since = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

/** The worker's one gate: settings when Zap may run here, else null. Any
 *  error counts as "Zap off", so the copilot keeps working as before. */
export async function zapSettingsFor(workspaceId: string): Promise<ZapWorkerSettings | null> {
  try {
    const s = await callRpc<ZapWorkerSettings | null>('zap_worker_settings', { p_workspace_id: workspaceId });
    return s && typeof s === 'object' && s.workspace_id ? s : null;
  } catch (e: any) {
    debug(`zap: settings read failed (${String(e?.message ?? e).slice(0, 120)}), Zap treated as off`);
    return null;
  }
}

/** A comment or DM no keyword rule answered: Zap when it is on, else the copilot. */
export async function handleUnmatched(target: TargetContext): Promise<void> {
  const zs = await zapSettingsFor(target.workspaceId);
  if (!zs) {
    // No Zap here: maybe the preview (p304), then the copilot as before.
    await zapPreview(target).catch(() => {});
    await handleAiReply(target);
    return;
  }
  if (autonomyFor(zs.autonomy, 'conversations', target.channelId) === 'off') {
    await handleAiReply(target);
    return;
  }
  try {
    await zapConversation(target, zs);
  } catch (e: any) {
    warn(`zap ${target.kind} ${target.id}: ${String(e?.message ?? e).slice(0, 200)}`);
  }
}

/** Recent texts Zap proposed on this channel (loop guard). */
async function recentProposals(workspaceId: string, channelId: string): Promise<string[]> {
  const rows = await rest<{ payload: { text?: unknown } | null }[]>(
    `/rest/v1/zap_actions?workspace_id=eq.${q(workspaceId)}&channel_id=eq.${q(channelId)}` +
      `&kind=in.(reply,dm)&created_at=gte.${q(since(7 * 24 * 60))}&select=payload&order=created_at.desc&limit=30`,
  );
  return (rows ?? []).map((r) => (typeof r.payload?.text === 'string' ? r.payload.text : '')).filter(Boolean);
}

async function proposalsForPerson(workspaceId: string, authorKey: string, cap: number): Promise<number> {
  const rows = await rest<{ id: string }[]>(
    `/rest/v1/zap_actions?workspace_id=eq.${q(workspaceId)}&author_key=eq.${q(authorKey)}` +
      `&status=neq.failed&created_at=gte.${q(since(24 * 60))}&select=id&limit=${Math.max(1, cap)}`,
  );
  return rows?.length ?? 0;
}

/** Claim this target: null when another run already did. */
async function claim(target: TargetContext): Promise<{ id: string } | null> {
  const rows = await rest<{ id: string }[]>('/rest/v1/zap_actions?on_conflict=target_kind,target_id', {
    method: 'POST',
    headers: { Prefer: 'return=representation,resolution=ignore-duplicates' },
    body: JSON.stringify([{
      workspace_id: target.workspaceId,
      skill: 'conversations',
      kind: target.kind === 'comment' ? 'reply' : 'dm',
      channel_id: target.channelId,
      target_kind: target.kind,
      target_id: target.id,
      author_key: target.authorKey.slice(0, 300),
      status: 'thinking',
      payload: {},
    }]),
  });
  return rows?.[0] ?? null;
}

async function startRun(workspaceId: string, trigger: 'comment' | 'dm' | 'daily' | 'weekly' | 'chat'): Promise<string | null> {
  try {
    const rows = await rest<{ id: string }[]>('/rest/v1/zap_runs', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify([{ workspace_id: workspaceId, trigger }]),
    });
    return rows?.[0]?.id ?? null;
  } catch (e: any) {
    warn(`zap: run not recorded (${String(e?.message ?? e).slice(0, 120)})`);
    return null;
  }
}

async function finishRun(runId: string | null, body: Record<string, unknown>): Promise<void> {
  if (!runId) return;
  try {
    await restPatch('zap_runs', runId, { finished_at: new Date().toISOString(), ...body });
  } catch (e: any) {
    warn(`zap: run ${runId} not closed (${String(e?.message ?? e).slice(0, 120)})`);
  }
}

/** How this account writes, with the past exchanges closest to this text. */
async function voiceFor(workspaceId: string, text: string, kind: 'comment' | 'message' | 'caption', limit: number): Promise<Voice> {
  try {
    const [v, rows] = await Promise.all([
      callRpc<Voice | null>('zap_voice_for', { p_workspace_id: workspaceId, p_text: text.slice(0, 1000), p_kind: kind, p_limit: limit }),
      rest<{ stats: VoiceStats | null }[]>(`/rest/v1/zap_voice?workspace_id=eq.${q(workspaceId)}&select=stats`).catch(() => []),
    ]);
    return { profile: String(v?.profile ?? ''), examples: Array.isArray(v?.examples) ? v!.examples : [], habits: rows?.[0]?.stats?.habits ?? {} };
  } catch (e: any) {
    warn(`zap: voice not loaded (${String(e?.message ?? e).slice(0, 120)})`);
    return { profile: '', examples: [] };
  }
}

/** The owner's own posts on these networks, for a draft to sound like. */
async function ownPosts(workspaceId: string, networks: string[]): Promise<Record<string, string[]>> {
  try {
    const rows = await rest<{ said: string; score: number; said_at: string; connected_channels: { provider: string } | null }[]>(
      `/rest/v1/zap_voice_examples?workspace_id=eq.${q(workspaceId)}&source=eq.caption&select=said,score,said_at,connected_channels(provider)&order=said_at.desc&limit=100`,
    );
    return postSamples((rows ?? []).map((r) => ({ provider: r.connected_channels?.provider ?? '', said: r.said, score: Number(r.score) || 0, said_at: r.said_at })), networks);
  } catch (e: any) {
    warn(`zap: own posts not loaded (${String(e?.message ?? e).slice(0, 120)})`);
    return {};
  }
}

/** The text of every post Zap drafted: not to be learned from. */
async function zapCaptions(workspaceId: string): Promise<string[]> {
  const rows = await rest<{ payload: { captions?: Record<string, unknown> } | null }[]>(
    `/rest/v1/zap_actions?workspace_id=eq.${q(workspaceId)}&kind=eq.post&select=payload&order=created_at.desc&limit=300`,
  );
  return (rows ?? []).flatMap((r) => Object.values(r.payload?.captions ?? {})).filter((t): t is string => typeof t === 'string');
}

/** What the published link pages say, as plain lines. */
async function pageFacts(workspaceId: string): Promise<string> {
  try {
    return factsText(await callRpc<unknown>('zap_workspace_facts', { p_workspace_id: workspaceId }), SITE);
  } catch (e: any) {
    warn(`zap: link page facts not loaded (${String(e?.message ?? e).slice(0, 120)})`);
    return '';
  }
}

/** Links in a DM become the account's own short links, so clicks are counted.
 *  The plain address stays when that fails or would not fit. */
async function trackLinks(workspaceId: string, text: string, limit: number): Promise<string> {
  let out = text;
  for (const url of trackable(text, SITE).sort((a, b) => b.length - a.length)) {
    try {
      const code = await callRpc<string | null>('zap_tracked_link', { p_workspace_id: workspaceId, p_url: url });
      if (code) out = out.split(url).join(`${SITE}/s/${code}`);
    } catch (e: any) {
      warn(`zap: link not shortened (${String(e?.message ?? e).slice(0, 120)})`);
    }
  }
  return out.length <= limit ? out : text;
}

async function recordCost(workspaceId: string, cost: { tokensIn: number; tokensOut: number; costMicros: number }): Promise<void> {
  try {
    await callRpc<void>('zap_record_cost', {
      p_workspace_id: workspaceId,
      p_tokens_in: cost.tokensIn,
      p_tokens_out: cost.tokensOut,
      p_cost_micros: cost.costMicros,
    });
  } catch (e: any) {
    warn(`zap: cost not recorded (${String(e?.message ?? e).slice(0, 120)})`);
  }
}

async function zapConversation(target: TargetContext, zs: ZapWorkerSettings): Promise<void> {
  const guard = readGuardrails(zs.guardrails);
  const autonomy = autonomyFor(zs.autonomy, 'conversations', target.channelId);
  const age = ageMinutes(target.createdAt);

  // Cheap checks first, so most skipped messages cost no extra queries.
  const early = zapBlock({
    provider: target.platform,
    canReply: providerCanReply(target.kind, target.platform),
    ageMinutes: age,
    someoneElsesThread: false,
    humanReplied: false,
    echoOfOurReply: false,
    proposalsForPersonToday: 0,
    perPersonDaily: guard.perPersonDaily,
  });
  if (early) {
    debug(`zap ${target.kind} ${target.id}: not handled (${early})`);
    return;
  }
  const [someoneElses, humanReplied, recent, forPerson] = await Promise.all([
    isSomeoneElsesThread(target),
    humanAlreadyReplied(target),
    recentProposals(target.workspaceId, target.channelId),
    proposalsForPerson(target.workspaceId, target.authorKey, guard.perPersonDaily),
  ]);
  const block = zapBlock({
    provider: target.platform,
    canReply: true,
    ageMinutes: age,
    someoneElsesThread: someoneElses,
    humanReplied,
    echoOfOurReply: looksLikeOurReply(target.body, recent),
    proposalsForPersonToday: forPerson,
    perPersonDaily: guard.perPersonDaily,
  });
  if (block) {
    info(`zap ${target.kind} ${target.id}: not handled (${block})`);
    return;
  }

  const action = await claim(target);
  if (!action) {
    debug(`zap ${target.kind} ${target.id}: already claimed`);
    return;
  }

  const usage = usageFor(target);
  let charged = false;
  try {
    const c = await callRpc<ConsumeResult>('zap_consume', {
      p_workspace_id: target.workspaceId,
      p_kind: usage.kind,
      p_request_id: usage.requestId,
    });
    if (!c?.ok) {
      await restPatch('zap_actions', action.id, {
        status: 'skipped',
        reason: String(c?.message ?? 'Zap limit reached.').slice(0, 300),
      });
      info(`zap ${target.kind} ${target.id}: skipped (${c?.message ?? 'limit'})`);
      return;
    }
    charged = !c.idempotent;
  } catch (e: any) {
    await restPatch('zap_actions', action.id, {
      status: 'failed',
      reason: `Could not check the Zap limit: ${String(e?.message ?? e).slice(0, 160)}`,
    });
    return;
  }

  const refund = async () => {
    if (!charged) return;
    try {
      await callRpc<boolean>('zap_refund', { p_request_id: usage.requestId });
    } catch (e: any) {
      warn(`zap: refund ${usage.requestId} failed (${String(e?.message ?? e).slice(0, 120)})`);
    }
  };

  const runId = await startRun(target.workspaceId, target.kind === 'comment' ? 'comment' : 'dm');
  const limit = replyLimit(target.kind, target.platform);
  const [thread, parent, voice, facts] = await Promise.all([
    loadThread(target),
    loadParent(target),
    voiceFor(target.workspaceId, target.body, target.kind, 5),
    pageFacts(target.workspaceId),
  ]);
  const text = typeof target.rating === 'number'
    ? `${target.rating} of 5 stars. ${target.body.trim() || '(No written review, stars only.)'}`
    : target.body;

  const res = await callFunction<ZapAgentReply>('zap-agent', {
    task: 'conversation',
    workspace_id: target.workspaceId,
    request_id: action.id,
    kind: target.kind,
    platform: target.platform,
    author_name: target.authorName ?? '',
    text,
    thread,
    parent,
    limit,
    role: zs.role ?? {},
    goals: zs.goals ?? {},
    voice,
    page_facts: facts,
  });

  if (!res || !res.ok) {
    const why = String(res?.error ?? 'The AI could not be reached.').slice(0, 300);
    await restPatch('zap_actions', action.id, { status: 'failed', reason: why, run_id: runId });
    await finishRun(runId, { status: 'failed', error: why, steps: 1 });
    await refund();
    info(`zap ${target.kind} ${target.id}: failed (${why})`);
    return;
  }

  const checked = readDecision(res, limit, guard.bannedWords);
  const cost = estimateCost(Number(res.prompt_chars) || text.length, String(res.reply ?? '').length + 80, res.byo === true);
  if (!checked.ok) {
    await restPatch('zap_actions', action.id, { status: 'failed', reason: checked.reason, run_id: runId, cost_micros: cost.costMicros });
    await finishRun(runId, { status: 'failed', error: checked.reason, steps: 1, tokens_in: cost.tokensIn, tokens_out: cost.tokensOut, cost_micros: cost.costMicros });
    await refund();
    return;
  }

  let d = checked.decision;
  if (d.action === 'reply') {
    // Prices and links must come from the account's own facts.
    const known = [facts, String(res.facts_text ?? ''), JSON.stringify(zs.role ?? {}), JSON.stringify(zs.goals ?? {})].join('\n');
    const problem = factProblem(d.reply, known, target.kind === 'comment');
    if (problem) d = { action: 'handover', reply: '', reason: problem, intent: d.intent };
    else if (target.kind === 'message' && hasLink(d.reply)) d = { ...d, reply: await trackLinks(target.workspaceId, d.reply, limit) };
  }
  const proposal =
    d.action === 'skip'
      ? { status: 'skipped', kind: target.kind === 'comment' ? 'reply' : 'dm' }
      : d.action === 'handover'
        ? { status: 'proposed', kind: 'handover' }
        : { status: 'proposed', kind: target.kind === 'comment' ? 'reply' : 'dm' };

  await restPatch('zap_actions', action.id, {
    ...proposal,
    run_id: runId,
    intent: d.intent,
    reason: d.reason || null,
    cost_micros: cost.costMicros,
    payload: {
      text: d.reply,
      target_preview: target.body.slice(0, 500),
      platform: target.platform,
      author_name: target.authorName,
      conversation_id: target.conversationId,
      voice_examples: voice.examples.length,
      mode: autonomy === 'auto' && d.action === 'reply' ? 'auto' : 'approve',
      autonomy,
      model: res.model ?? null,
    },
  });
  await finishRun(runId, { status: 'done', steps: 1, tokens_in: cost.tokensIn, tokens_out: cost.tokensOut, cost_micros: cost.costMicros });
  await recordCost(target.workspaceId, cost);
  info(`zap ${target.kind} ${target.id}: ${d.action} proposed (intent ${d.intent})`);
  if (proposal.status !== 'proposed') return;

  // Autopilot: a plain reply goes out after a short wait (re-checked then).
  // Handovers, and anything autopilot can't send, wait for a person.
  if (d.action === 'reply' && autonomy === 'auto') {
    try {
      const r = await callRpc<{ ok?: boolean; message?: string }>('zap_auto_send', {
        p_action: action.id,
        p_delay: autoDelaySeconds(action.id),
      });
      if (r?.ok) {
        info(`zap ${target.kind} ${target.id}: autopilot reply queued`);
        return;
      }
      info(`zap ${target.kind} ${target.id}: autopilot held (${r?.message ?? 'unknown'}), waiting for a person`);
    } catch (e: any) {
      warn(`zap ${target.kind} ${target.id}: autopilot failed (${String(e?.message ?? e).slice(0, 160)})`);
    }
  }
  await nudge(target.workspaceId);
}

/** Tell owners and admins something is waiting (at most every 3 hours). */
async function nudge(workspaceId: string): Promise<void> {
  try {
    await callRpc<number>('zap_nudge', { p_workspace_id: workspaceId });
  } catch (e: any) {
    warn(`zap: nudge failed (${String(e?.message ?? e).slice(0, 120)})`);
  }
}

/* ------------------------------------------------------- send-time check --- */

interface SendRow {
  id: string;
  workspace_id: string;
  status: string;
  auto: boolean;
  channel_id: string | null;
  target_kind: 'comment' | 'message' | null;
  target_id: string | null;
}

/** Is the comment or message still there, and did someone answer it since? */
async function targetState(a: SendRow): Promise<{ exists: boolean; answered: boolean }> {
  if (!a.target_id) return { exists: false, answered: false };
  if (a.target_kind === 'comment') {
    const rows = await rest<{ external_id: string; platform: string }[]>(
      `/rest/v1/comments?id=eq.${q(a.target_id)}&workspace_id=eq.${q(a.workspace_id)}&select=external_id,platform`,
    );
    const c = rows?.[0];
    if (!c) return { exists: false, answered: false };
    const own = await rest<{ id: string }[]>(
      `/rest/v1/comments?workspace_id=eq.${q(a.workspace_id)}&platform=eq.${q(c.platform)}` +
        `&parent_external_id=eq.${q(c.external_id)}&is_own=eq.true&select=id&limit=1`,
    );
    return { exists: true, answered: !!own?.length };
  }
  const rows = await rest<{ conversation_id: string; sent_at: string }[]>(
    `/rest/v1/messages?id=eq.${q(a.target_id)}&select=conversation_id,sent_at`,
  );
  const m = rows?.[0];
  if (!m) return { exists: false, answered: false };
  const out = await rest<{ id: string }[]>(
    `/rest/v1/messages?conversation_id=eq.${q(m.conversation_id)}&direction=eq.out` +
      `&sent_at=gt.${q(m.sent_at)}&select=id&limit=1`,
  );
  return { exists: true, answered: !!out?.length };
}

/**
 * Called by the reply / DM job right before it sends (sync.ts). False means
 * do not send; the action then shows why (back to waiting for a person, gone,
 * or answered by a teammate).
 */
export async function zapSendAllowed(actionId: string): Promise<boolean> {
  const rows = await rest<SendRow[]>(
    `/rest/v1/zap_actions?id=eq.${q(actionId)}&select=id,workspace_id,status,auto,channel_id,target_kind,target_id`,
  );
  const a = rows?.[0];
  if (!a) {
    info(`zap send ${actionId}: the action is gone, not sent`);
    return false;
  }
  const zs = a.auto ? await zapSettingsFor(a.workspace_id) : null;
  const state = await targetState(a);
  const v = zapSendCheck({
    status: a.status,
    auto: a.auto === true,
    zapOn: !!zs,
    autonomy: zs ? autonomyFor(zs.autonomy, 'conversations', a.channel_id) : 'off',
    targetExists: state.exists,
    answered: state.answered,
  });
  if (v.send) return true;
  if (v.status === 'proposed') {
    await restPatch('zap_actions', a.id, { status: 'proposed', auto: false, decided_at: null, decided_by: null, reason: v.reason });
    await nudge(a.workspace_id);
  } else if (v.status) {
    await restPatch('zap_actions', a.id, { status: v.status, reason: v.reason });
  }
  info(`zap send ${actionId}: not sent (${v.reason})`);
  return false;
}

/* --------------------------------------------------------------- daily --- */

/** A job may run 120 s; a new AI call starts only while one still fits. */
const DAILY_START_BY_MS = 55_000;
const AI_CALL_MS = 48_000;
const VOICE_EVERY_DAYS = 7;
/** New post drafts in one daily run, at most. */
const POSTS_PER_RUN = 2;

interface Spend { steps: number; tokensIn: number; tokensOut: number; costMicros: number }

interface VoiceStats { replies?: number; captions?: number; habits?: Record<string, unknown> }

/** Learn how the account writes: once a week, or sooner while there was
 *  nothing to learn from or the spelling was never counted. A failed AI call keeps the last profile. */
async function learnVoice(workspaceId: string, spend: Spend): Promise<string> {
  const rows = await rest<{ profile: string; learned_at: string | null; stats: VoiceStats | null }[]>(
    `/rest/v1/zap_voice?workspace_id=eq.${q(workspaceId)}&select=profile,learned_at,stats`,
  );
  const last = rows?.[0];
  const had = (last?.stats?.replies ?? 0) + (last?.stats?.captions ?? 0) > 0 && !!last?.stats?.habits;
  if (last?.learned_at && had && ageMinutes(last.learned_at) < VOICE_EVERY_DAYS * 24 * 60 - 60) return 'up to date';

  const [found, zapWrote] = await Promise.all([
    callRpc<VoiceSources>('zap_voice_sources', { p_workspace_id: workspaceId }),
    zapCaptions(workspaceId),
  ]);
  const src = withoutZapPosts(found, zapWrote);
  const examples = pickExamples(src);
  if (!examples.length) return 'nothing to learn from yet';
  const replies = examples.filter((e) => e.source !== 'caption');
  const captions = examples.filter((e) => e.source === 'caption');
  const measured = measuredLines(examples);
  const samples = spellingSamples(src);

  const res = await callFunction<ZapAgentReply>('zap-agent', {
    task: 'voice',
    workspace_id: workspaceId,
    replies: [...replies].sort((a, b) => b.said_at.localeCompare(a.said_at)).slice(0, 40).map((e) => ({ source: e.source, asked: e.asked, said: e.said })),
    captions: captions.slice(0, 15).map((e) => e.said),
    samples,
    measured,
  }, AI_CALL_MS);
  const rules = res?.ok ? String(res.profile ?? '').trim() : '';
  if (rules) {
    const cost = estimateCost(Number(res!.prompt_chars) || 0, rules.length, res!.byo === true);
    spend.steps += 1;
    spend.tokensIn += cost.tokensIn;
    spend.tokensOut += cost.tokensOut;
    spend.costMicros += cost.costMicros;
    await recordCost(workspaceId, cost);
  } else if (last?.profile) {
    return `kept the last profile (${String(res?.error ?? 'the AI could not be reached').slice(0, 120)})`;
  }
  // Without the AI the measured lines and the examples still help; stats stay
  // empty so tomorrow's run tries again.
  await callRpc<number>('zap_voice_save', {
    p_workspace_id: workspaceId,
    p_profile: [measured, rules].filter(Boolean).join('\n'),
    p_stats: rules ? { replies: replies.length, captions: captions.length, habits: res!.habits ?? {} } : {},
    p_examples: examples,
  });
  return `learned from ${replies.length} replies and ${captions.length} captions`;
}

interface Calendar { timezone: string; planned: number; open: string[]; best_hours: HourCell[] }
interface Material {
  channels: { id: string; provider: string }[];
  notes: { id: string; kind: string; title: string; body: string }[];
  media: { media_id: string; kind: string; about: string }[];
  recent: string[];
}

interface PostAsk {
  /** What the owner asked for in the Zap chat (Phase 7). */
  brief: string;
  /** The chat message the drafts belong to (shown as its cards). */
  chatMessageId: string;
}

/** Draft one post for one day (an empty one, or the one asked for in chat). Returns what happened, for the run. */
async function proposePost(zs: ZapWorkerSettings, day: string, cal: Calendar, runId: string | null, spend: Spend, ask?: PostAsk): Promise<{ ok: boolean; stop: boolean; note: string }> {
  const ws = zs.workspace_id;
  const guard = readGuardrails(zs.guardrails);
  // Fresh each time, so the second draft of a run knows about the first.
  const m = await callRpc<Material>('zap_post_material', { p_workspace_id: ws });
  const channels = m.channels.filter((c) => POST_NETWORKS[c.provider] && autonomyFor(zs.autonomy, 'posting', c.id) !== 'off');
  const networks = [...new Set(channels.map((c) => c.provider))]
    .map((p) => POST_NETWORKS[p])
    .filter((n) => n.needs === 'none' || m.media.length > 0);
  if (!networks.length) return { ok: false, stop: true, note: 'no channel Zap can draft for' };

  const facts = await pageFacts(ws);
  const about = zs.role && typeof zs.role === 'object' ? String((zs.role as Record<string, unknown>).about ?? '').trim() : '';
  if (!facts && !m.notes.length && !about && !ask) return { ok: false, stop: true, note: 'nothing to write about yet (no content bank notes, link page or business details)' };

  const slot = bestSlot(day, cal.timezone, cal.best_hours, ws);
  let action: { id: string } | undefined;
  try {
    const rows = await rest<{ id: string }[]>('/rest/v1/zap_actions', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      // A post asked for in chat takes no calendar day: it may share one.
      body: JSON.stringify([{
        workspace_id: ws, run_id: runId, skill: 'posting', kind: 'post', status: 'thinking',
        plan_day: ask ? null : day, payload: ask ? { chat_message_id: ask.chatMessageId, brief: ask.brief } : {},
      }]),
    });
    action = rows?.[0];
  } catch (e: any) {
    // The unique day index: another run is already on it.
    return { ok: false, stop: false, note: `${day}: already taken (${String(e?.message ?? e).slice(0, 80)})` };
  }
  if (!action) return { ok: false, stop: true, note: 'could not save the draft' };

  const requestId = `zap:post:${action.id}`;
  const close = async (status: 'failed' | 'skipped', reason: string) => {
    await restPatch('zap_actions', action!.id, { status, reason: reason.slice(0, 300) });
  };
  try {
    const c = await callRpc<ConsumeResult>('zap_consume', { p_workspace_id: ws, p_kind: 'post', p_request_id: requestId });
    if (!c?.ok) {
      const why = String(c?.message ?? 'Zap post limit reached.');
      await close('skipped', why);
      return { ok: false, stop: true, note: why };
    }
  } catch (e: any) {
    await close('failed', 'Could not check the Zap limit.');
    return { ok: false, stop: true, note: String(e?.message ?? e).slice(0, 160) };
  }

  try {
    const [learned, samples, performance] = await Promise.all([
      voiceFor(ws, '', 'caption', 6),
      ownPosts(ws, networks.map((n) => n.provider)),
      lastFocus(ws),
    ]);
    const voice: Voice = { ...learned, samples };
    const when = new Intl.DateTimeFormat('en-GB', { timeZone: cal.timezone, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(slot.at);
    const res = await callFunction<ZapAgentReply>('zap-agent', {
      task: 'post',
      workspace_id: ws,
      when,
      networks: networks.map((n) => ({ provider: n.provider, limit: n.limit, needs: n.needs })),
      role: zs.role ?? {},
      goals: zs.goals ?? {},
      page_facts: facts,
      notes: m.notes.map((n) => ({ title: n.title, body: n.body })),
      media: m.media.map((x) => ({ kind: x.kind, about: x.about })),
      recent: m.recent.slice(0, 30),
      voice,
      performance,
      ...(ask ? { brief: ask.brief } : {}),
    }, AI_CALL_MS);
    if (res?.ok) {
      const cost = estimateCost(Number(res.prompt_chars) || 0, JSON.stringify(res.post ?? {}).length, res.byo === true);
      spend.steps += 1;
      spend.tokensIn += cost.tokensIn;
      spend.tokensOut += cost.tokensOut;
      spend.costMicros += cost.costMicros;
      await recordCost(ws, cost);
      const known = [facts, JSON.stringify(zs.role ?? {}), JSON.stringify(zs.goals ?? {}), ...m.notes.map((n) => `${n.title} ${n.body}`)].join('\n');
      const r = readPost(res.post, { networks, media: m.media, noteCount: m.notes.length, recent: m.recent, known, bannedWords: guard.bannedWords });
      if (r.ok) {
        const p = r.post;
        const used = channels.filter((c) => p.captions[c.provider]);
        const autopilot = used.length > 0 && used.every((c) => autonomyFor(zs.autonomy, 'posting', c.id) === 'auto');
        await restPatch('zap_actions', action.id, {
          status: 'proposed',
          reason: p.reason || null,
          cost_micros: cost.costMicros,
          payload: {
            topic: p.topic,
            captions: p.captions,
            targets: used.map((c) => ({ channel_id: c.id, provider: c.provider, autonomy: autonomyFor(zs.autonomy, 'posting', c.id) })),
            media_id: p.media === null ? null : m.media[p.media].media_id,
            sources: p.notes.map((i) => m.notes[i].id),
            scheduled_at: slot.at.toISOString(),
            timezone: cal.timezone,
            best_time: slot.learned,
            dropped: p.dropped,
            mode: autopilot ? 'auto' : 'approve',
            model: res.model ?? null,
            ...(ask ? { chat_message_id: ask.chatMessageId, brief: ask.brief } : {}),
          },
        });
        if (autopilot) {
          // Every channel of this post is on autopilot: schedule it like Create.
          const s = await callRpc<{ ok?: boolean; message?: string }>('zap_auto_post', { p_action: action.id }).catch((e: any) => ({
            ok: false,
            message: String(e?.message ?? e).slice(0, 160),
          }));
          if (s?.ok) return { ok: true, stop: false, note: `${day}: ${p.topic || 'post'} scheduled by autopilot` };
          return { ok: true, stop: false, note: `${day}: ${p.topic || 'post'} drafted (autopilot held: ${s?.message ?? 'unknown'})` };
        }
        return { ok: true, stop: false, note: `${day}: ${p.topic || 'post'} drafted` };
      }
      await close(r.nothing ? 'skipped' : 'failed', r.reason);
      await callRpc<boolean>('zap_refund', { p_request_id: requestId });
      return { ok: false, stop: r.nothing, note: `${day}: ${r.reason}` };
    }
    const why = String(res?.error ?? 'The AI could not be reached.');
    await close('failed', why);
    await callRpc<boolean>('zap_refund', { p_request_id: requestId });
    return { ok: false, stop: true, note: why.slice(0, 160) };
  } catch (e: any) {
    // Never leave the day claimed or the allowance spent on a crash.
    const why = String(e?.message ?? e).slice(0, 160);
    await close('failed', why).catch(() => undefined);
    await callRpc<boolean>('zap_refund', { p_request_id: requestId }).catch(() => undefined);
    return { ok: false, stop: true, note: why };
  }
}

/**
 * Replies a person corrected before sending become 'edit' voice examples
 * (kept across the weekly refresh and ranked first), with personal details
 * removed like every other example. Idempotent: one example per action.
 */
async function saveEdits(workspaceId: string): Promise<number> {
  const rows = await rest<{ id: string; channel_id: string | null; decided_at: string | null; payload: Record<string, unknown> | null }[]>(
    `/rest/v1/zap_actions?workspace_id=eq.${q(workspaceId)}&kind=in.(reply,dm,handover)&status=eq.done&auto=eq.false` +
      `&decided_at=gte.${q(since(8 * 24 * 60))}&payload->>edited=eq.true&select=id,channel_id,decided_at,payload&limit=50`,
  );
  const examples = (rows ?? [])
    .map((r) => {
      const p = r.payload ?? {};
      const person = typeof p.author_name === 'string' ? p.author_name : null;
      const said = maskPersonal(String(p.sent_text ?? ''), person).slice(0, 3000);
      return {
        workspace_id: workspaceId,
        channel_id: r.channel_id,
        source: 'edit',
        source_id: r.id,
        asked: maskPersonal(String(p.target_preview ?? ''), person).slice(0, 1000),
        said,
        score: 1,
        said_at: r.decided_at ?? new Date().toISOString(),
      };
    })
    .filter((e) => e.channel_id && e.said.trim());
  if (!examples.length) return 0;
  await rest('/rest/v1/zap_voice_examples?on_conflict=workspace_id,source,source_id', {
    method: 'POST',
    headers: { Prefer: 'return=minimal,resolution=ignore-duplicates' },
    body: JSON.stringify(examples),
  });
  return examples.length;
}

/**
 * zap_daily: one per workspace per day at its own random time. Tidies old
 * proposals, learns the account's voice when due, drafts posts for empty days
 * and records the check-up. One skill failing never stops the others.
 */
export async function handleZapDaily(job: Job): Promise<void> {
  const workspaceId = String(job.payload?.workspace_id ?? '');
  if (!workspaceId) throw new Error(`job ${job.id}: zap_daily needs workspace_id`);
  const zs = await zapSettingsFor(workspaceId);
  if (!zs) {
    debug(`zap_daily ${workspaceId}: Zap is off, nothing to do`);
    return;
  }
  const started = Date.now();
  const runId = await startRun(workspaceId, 'daily');
  const spend: Spend = { steps: 0, tokensIn: 0, tokensOut: 0, costMicros: 0 };
  const said = (e: any) => `failed: ${String(e?.message ?? e).slice(0, 160)}`;
  let voice = '';
  const posting: string[] = [];
  try {
    await callRpc<number>('zap_expire_proposals', { p_workspace_id: workspaceId });
  } catch (e: any) {
    warn(`zap_daily ${workspaceId}: expiry ${said(e)}`);
  }
  let edits = 0;
  try {
    edits = await saveEdits(workspaceId);
  } catch (e: any) {
    warn(`zap_daily ${workspaceId}: edits ${said(e)}`);
  }
  try {
    voice = await learnVoice(workspaceId, spend);
  } catch (e: any) {
    voice = said(e);
    warn(`zap_daily ${workspaceId}: voice ${voice}`);
  }
  try {
    const cal = await callRpc<Calendar>('zap_calendar', { p_workspace_id: workspaceId });
    let room = Math.min(POSTS_PER_RUN, postsPerWeek(zs.goals) - Number(cal.planned || 0));
    if (room <= 0) posting.push('the week is full');
    for (const day of cal.open ?? []) {
      if (room <= 0 || Date.now() - started > DAILY_START_BY_MS) break;
      const r = await proposePost(zs, day, cal, runId, spend);
      posting.push(r.note);
      if (r.stop) break;
      room -= 1; // a failed day also uses the turn, so a bad day can't loop
    }
  } catch (e: any) {
    posting.push(said(e));
    warn(`zap_daily ${workspaceId}: posting ${said(e)}`);
  }
  const totals = { steps: spend.steps, tokens_in: spend.tokensIn, tokens_out: spend.tokensOut, cost_micros: spend.costMicros };
  try {
    const summary = await callRpc<Record<string, unknown>>('zap_daily_checkup', { p_workspace_id: workspaceId });
    await finishRun(runId, { status: 'done', summary: { ...(summary ?? {}), voice, posting, edits }, ...totals });
    info(`zap_daily ${workspaceId}: voice ${voice}; edits ${edits}; posts: ${posting.join(' | ') || 'none'}`);
  } catch (e: any) {
    // The work above is saved; a retry would only repeat it.
    await finishRun(runId, { status: 'failed', error: said(e), summary: { voice, posting, edits }, ...totals });
    warn(`zap_daily ${workspaceId}: check-up ${said(e)}`);
  }
  // Last week's report, once (Monday or later in the workspace's time). Its own
  // job, so the review's AI call never squeezes this run.
  try {
    const week = await callRpc<string | null>('zap_queue_report', { p_workspace_id: workspaceId });
    if (week) info(`zap_daily ${workspaceId}: weekly report for ${week} queued`);
  } catch (e: any) {
    warn(`zap_daily ${workspaceId}: report ${said(e)}`);
  }
  // Drafts that wait for a person: one nudge (no-op when nothing waits).
  await nudge(workspaceId);
}

/* ---------------------------------------------------------------- chat --- */

/** Posts asked for in the Zap chat (p306): drafted like the daily ones, one a day from the start day. */
export async function handleZapChatPost(job: Job): Promise<void> {
  const p = job.payload ?? {};
  const workspaceId = String(p.workspace_id ?? '');
  const messageId = String(p.message_id ?? '');
  const brief = String(p.brief ?? '').slice(0, 600);
  const count = Math.min(3, Math.max(1, Math.round(Number(p.count) || 1)));
  if (!workspaceId || !messageId || !brief) throw new Error(`job ${job.id}: zap_chat_post needs workspace_id, message_id and brief`);
  const zs = await zapSettingsFor(workspaceId);
  if (!zs) {
    await rest('/rest/v1/zap_actions', {
      method: 'POST',
      body: JSON.stringify([{ workspace_id: workspaceId, skill: 'posting', kind: 'post', status: 'skipped',
        reason: 'Zap is off or paused, so it did not draft these.', payload: { chat_message_id: messageId, brief } }]),
    }).catch(() => undefined);
    return;
  }
  const runId = await startRun(workspaceId, 'chat');
  const spend: Spend = { steps: 0, tokensIn: 0, tokensOut: 0, costMicros: 0 };
  const notes: string[] = [];
  // The first post should already sound like the owner (no-op once learned).
  await learnVoice(workspaceId, spend).catch((e: any) => warn(`zap_chat_post ${workspaceId}: voice ${String(e?.message ?? e).slice(0, 160)}`));
  try {
    const cal = await callRpc<Calendar>('zap_calendar', { p_workspace_id: workspaceId });
    const days = chatPostDays(typeof p.start === 'string' ? p.start : null, cal.timezone, count);
    for (const day of days) {
      const r = await proposePost(zs, day, cal, runId, spend, { brief, chatMessageId: messageId });
      notes.push(r.note);
      if (r.stop) break;
    }
    await finishRun(runId, { status: 'done', summary: { posting: notes }, steps: spend.steps, tokens_in: spend.tokensIn, tokens_out: spend.tokensOut, cost_micros: spend.costMicros });
    info(`zap_chat_post ${workspaceId}: ${notes.join(' | ')}`);
  } catch (e: any) {
    await finishRun(runId, { status: 'failed', error: String(e?.message ?? e).slice(0, 300), summary: { posting: notes }, cost_micros: spend.costMicros });
    warn(`zap_chat_post ${workspaceId}: ${String(e?.message ?? e).slice(0, 160)}`);
  }
  await nudge(workspaceId);
}

/* -------------------------------------------------------------- report --- */

/** What the last weekly review said to do more and less of, for post drafts. */
async function lastFocus(workspaceId: string): Promise<{ more: string[]; less: string[] }> {
  try {
    const rows = await rest<{ review: Partial<Review> | null }[]>(
      `/rest/v1/zap_reports?workspace_id=eq.${encodeURIComponent(workspaceId)}&select=review&order=week_start.desc&limit=1`,
    );
    const f = rows?.[0]?.review?.focus;
    return { more: Array.isArray(f?.more) ? f!.more.slice(0, 3) : [], less: Array.isArray(f?.less) ? f!.less.slice(0, 3) : [] };
  } catch {
    return { more: [], less: [] };
  }
}

/**
 * zap_report: last week's report for one workspace (p303). The numbers come
 * from zap_week_stats; zap-agent writes a short review, which may only quote
 * numbers in the data (zapReport.ts). Saved once per week (a retry finds it
 * saved and stops), then owners and admins get a notification, a push and
 * the email (zap-report-email).
 */
export async function handleZapReport(job: Job): Promise<void> {
  const workspaceId = String(job.payload?.workspace_id ?? '');
  const weekStart = String(job.payload?.week_start ?? '');
  if (!workspaceId || !/^\d{4}-\d{2}-\d{2}$/.test(weekStart)) throw new Error(`job ${job.id}: zap_report needs workspace_id and week_start`);
  const zs = await zapSettingsFor(workspaceId);
  if (!zs) {
    debug(`zap_report ${workspaceId}: Zap is off or paused, no report`);
    return;
  }
  const stats = await callRpc<WeekStats>('zap_week_stats', { p_workspace_id: workspaceId, p_week_start: weekStart });
  const derived = derive(stats);
  const runId = await startRun(workspaceId, 'weekly');
  let review: Review = readReview(null, stats, derived);
  let cost = { tokensIn: 0, tokensOut: 0, costMicros: 0 };
  let model: string | null = null;
  try {
    const res = await callFunction<ZapAgentReply>('zap-agent', {
      task: 'review',
      workspace_id: workspaceId,
      stats: reviewInput(stats, derived),
      role: zs.role ?? {},
      goals: zs.goals ?? {},
    }, AI_CALL_MS);
    if (res?.ok) {
      cost = estimateCost(Number(res.prompt_chars) || 0, JSON.stringify(res.review ?? {}).length, res.byo === true);
      await recordCost(workspaceId, cost);
      review = readReview(res.review, stats, derived);
      model = res.model ?? null;
    } else {
      warn(`zap_report ${workspaceId}: review not written (${String(res?.error ?? 'no answer').slice(0, 120)}), plain report`);
    }
  } catch (e: any) {
    warn(`zap_report ${workspaceId}: review failed (${String(e?.message ?? e).slice(0, 120)}), plain report`);
  }
  const id = await callRpc<string | null>('zap_save_report', {
    p_workspace_id: workspaceId,
    p_week_start: weekStart,
    p_stats: { ...stats, derived },
    p_review: { ...review, model },
  });
  await finishRun(runId, {
    status: 'done',
    steps: model ? 1 : 0,
    tokens_in: cost.tokensIn,
    tokens_out: cost.tokensOut,
    cost_micros: cost.costMicros,
    summary: { report: id, week: weekStart, headline: review.headline, plain: review.plain === true },
  });
  if (!id) {
    debug(`zap_report ${workspaceId}: ${weekStart} was already saved`);
    return;
  }
  info(`zap_report ${workspaceId}: ${weekStart} saved (${review.headline})`);
  try {
    const sent = await callFunction<{ ok?: boolean; sent?: number; to?: number; error?: string }>('zap-report-email', { report_id: id }, 40_000);
    if (!sent?.ok) warn(`zap_report ${workspaceId}: email not sent (${String(sent?.error ?? 'unknown').slice(0, 120)})`);
    else if ((sent.to ?? 0) > 0 && !sent.sent) warn(`zap_report ${workspaceId}: email reached none of ${sent.to} people (is email set up?)`);
    else info(`zap_report ${workspaceId}: emailed ${sent.sent ?? 0} of ${sent.to ?? 0}`);
  } catch (e: any) {
    // The report is saved and shown in the app; the email is a bonus.
    warn(`zap_report ${workspaceId}: email failed (${String(e?.message ?? e).slice(0, 120)})`);
  }
}

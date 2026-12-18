/**
 * Inbox copilot (p203): AI replies to comments and DMs.
 *
 * Runs inside the auto_reply job when no keyword rule matched. The AI call
 * itself lives in the inbox-copilot edge function (shared provider layer,
 * bring-your-own key on self-hosted installs, credits on hosted); this module
 * decides whether to ask at all, stores the draft, and in auto mode sends it
 * through the normal reply_comment / send_message jobs.
 *
 *   draft (default)  the reply waits in ai_reply_drafts for a teammate
 *   auto             sent after the checks below, re-checked at send time;
 *                    anything that fails a check stays a draft with a reason
 *
 * Safety first: no backlog answers, never someone else's thread, never after a
 * teammate answered, a workspace-wide daily cap and at most a few automatic
 * replies per person per day (so two bots can't talk to each other forever).
 */
import { callFunction, callRpc, rest } from './db';
import { restPatch } from './rest';
import { debug, info, warn } from './logger';
import {
  TIER_LIMITS,
  humanAlreadyReplied,
  isSomeoneElsesThread,
  loadSettings,
  loadTarget,
  providerCanReply,
  replyLimit,
  replyTier,
  type TargetContext,
} from './autoReply';

export interface AiReplySettings {
  workspace_id: string;
  enabled: boolean;
  comments: boolean;
  messages: boolean;
  mode: 'draft' | 'auto';
  instructions: string;
  daily_cap: number;
}

interface DraftRow {
  id: string;
  workspace_id: string;
  target_kind: 'comment' | 'message';
  target_id: string;
  status: string;
  draft_text: string;
  auto: boolean;
}

interface CopilotReply {
  ok: boolean;
  reply?: string;
  escalate?: boolean;
  reason?: string;
  model?: string;
  error?: string;
}

/** Never draft for anything older than this: a first sync imports a backlog. */
export const DRAFT_MAX_AGE_MINUTES = 24 * 60;
/** Auto mode only answers fresh messages; older ones become drafts. */
export const AUTO_MAX_AGE_MINUTES = 60;
/** Automatic replies to one person per rolling day (bot-loop guard). */
export const AUTO_PER_PERSON_DAILY = 3;
/** Auto replies wait at least this long, so a teammate can still step in. */
export const AUTO_MIN_DELAY_SECONDS = 60;
/** AI drafts for one person per rolling day: one account spamming comments
 *  or DMs can't use up the workspace's daily allowance (or its credits). */
export const DRAFT_PER_PERSON_DAILY = 10;

const q = (v: string) => encodeURIComponent(v);
const since = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

export function ageMinutes(createdAt: string, now = Date.now()): number {
  const t = Date.parse(createdAt);
  return Number.isFinite(t) ? Math.max(0, (now - t) / 60_000) : 0;
}

/**
 * Why no AI draft is written for this message, or null when one may be.
 * Every draft is an AI call (1 credit), so the daily limit
 * counts drafts written, not only replies sent. Messages over the limit stay
 * in the Comments / Messages inbox for a person. Pure, so it is unit-tested.
 */
export function draftBlock(input: {
  draftsToday: number;
  dailyCap: number;
  draftsForPersonToday: number;
}): string | null {
  if (input.draftsToday >= input.dailyCap) return `Daily AI reply limit reached (${input.dailyCap}).`;
  if (input.draftsForPersonToday >= DRAFT_PER_PERSON_DAILY) {
    return `Already wrote ${DRAFT_PER_PERSON_DAILY} AI replies for this person today.`;
  }
  return null;
}

/** Copilot on for this kind of inbound item? */
export function copilotCovers(s: AiReplySettings | null, kind: 'comment' | 'message'): boolean {
  return !!s?.enabled && (kind === 'comment' ? s.comments : s.messages);
}

/**
 * Why auto mode must not send this reply on its own (it stays a draft), or
 * null when it may. Pure, so the rules are unit-tested.
 */
export function autoSendBlock(input: {
  dryRun: boolean;
  ageMinutes: number;
  replyLength: number;
  limit: number;
  sentToday: number;
  dailyCap: number;
  sentToPersonToday: number;
}): string | null {
  if (input.dryRun) return 'Automations are in dry-run mode, so this was kept as a draft.';
  if (input.ageMinutes > AUTO_MAX_AGE_MINUTES) {
    return `Older than ${AUTO_MAX_AGE_MINUTES} minutes, so it waits for a person.`;
  }
  if (input.replyLength > input.limit) return `Reply is over the ${input.limit} character limit.`;
  if (input.sentToday >= input.dailyCap) return `Daily AI reply limit reached (${input.dailyCap}).`;
  if (input.sentToPersonToday >= AUTO_PER_PERSON_DAILY) {
    return `Already sent ${AUTO_PER_PERSON_DAILY} automatic replies to this person today.`;
  }
  return null;
}

/* -------------------------------- DB access ------------------------------- */

export async function loadAiSettings(workspaceId: string): Promise<AiReplySettings | null> {
  const rows = await rest<AiReplySettings[]>(
    `/rest/v1/ai_reply_settings?workspace_id=eq.${q(workspaceId)}` +
      '&select=workspace_id,enabled,comments,messages,mode,instructions,daily_cap',
  );
  return rows?.[0] ?? null;
}

async function claimDraft(target: TargetContext): Promise<DraftRow | null> {
  const rows = await rest<DraftRow[]>('/rest/v1/ai_reply_drafts?on_conflict=target_kind,target_id', {
    method: 'POST',
    headers: { Prefer: 'return=representation,resolution=ignore-duplicates' },
    body: JSON.stringify([{
      workspace_id: target.workspaceId,
      channel_id: target.channelId,
      target_kind: target.kind,
      target_id: target.id,
      conversation_id: target.conversationId,
      platform: target.platform,
      author_name: target.authorName,
      author_key: target.authorKey,
      target_preview: target.body.slice(0, 500),
      status: 'generating',
    }]),
  });
  return rows?.[0] ?? null;
}

/** AI drafts written in the last 24 hours (failed calls are refunded, so they don't count). */
async function countDrafts(workspaceId: string, extra: string, cap: number): Promise<number> {
  const rows = await rest<{ id: string }[]>(
    `/rest/v1/ai_reply_drafts?workspace_id=eq.${q(workspaceId)}&status=neq.failed` +
      `&created_at=gte.${q(since(24 * 60))}${extra}` +
      `&select=id&limit=${Math.max(1, Math.min(cap, 1000))}`,
  );
  return rows?.length ?? 0;
}

async function countAuto(workspaceId: string, extra: string, cap: number): Promise<number> {
  const rows = await rest<{ id: string }[]>(
    `/rest/v1/ai_reply_drafts?workspace_id=eq.${q(workspaceId)}&auto=eq.true` +
      `&status=in.(sending,sent)&created_at=gte.${q(since(24 * 60))}${extra}` +
      `&select=id&limit=${Math.max(1, Math.min(cap, 1000))}`,
  );
  return rows?.length ?? 0;
}

/** The last few messages of a DM thread, oldest first, for context. */
export async function loadThread(target: TargetContext): Promise<{ from_me: boolean; text: string }[]> {
  if (target.kind !== 'message' || !target.conversationId) return [];
  const rows = await rest<{ direction: string; body: string | null; id: string }[]>(
    `/rest/v1/messages?conversation_id=eq.${q(target.conversationId)}` +
      `&select=id,direction,body&order=sent_at.desc&limit=9`,
  );
  return (rows ?? [])
    .filter((m) => m.id !== target.id && m.body)
    .reverse()
    .map((m) => ({ from_me: m.direction === 'out', text: String(m.body).slice(0, 600) }));
}

/** For a comment that answers one of ours: what we said. */
export async function loadParent(target: TargetContext): Promise<string> {
  if (target.kind !== 'comment' || !target.parentExternalId) return '';
  const rows = await rest<{ body: string | null }[]>(
    `/rest/v1/comments?platform=eq.${q(target.platform)}&external_id=eq.${q(target.parentExternalId)}` +
      '&select=body&limit=1',
  );
  return String(rows?.[0]?.body ?? '').slice(0, 1000);
}

/* --------------------------------- the step ------------------------------- */

/**
 * Called by handleAutoReply when no keyword rule matched. Never throws: an AI
 * problem must not fail the auto_reply job (it has nothing left to retry).
 */
export async function handleAiReply(target: TargetContext): Promise<void> {
  try {
    await run(target);
  } catch (e: any) {
    warn(`ai_reply ${target.kind} ${target.id}: ${String(e?.message ?? e).slice(0, 200)}`);
  }
}

async function run(target: TargetContext): Promise<void> {
  const settings = await loadAiSettings(target.workspaceId);
  if (!copilotCovers(settings, target.kind)) return;
  const s = settings as AiReplySettings;

  if (!providerCanReply(target.kind, target.platform)) return;
  const age = ageMinutes(target.createdAt);
  if (age > DRAFT_MAX_AGE_MINUTES) {
    debug(`ai_reply ${target.kind} ${target.id}: too old (${Math.round(age)} min)`);
    return;
  }
  if (await isSomeoneElsesThread(target)) return;
  if (await humanAlreadyReplied(target)) return;

  const [draftsToday, draftsForPerson] = await Promise.all([
    countDrafts(target.workspaceId, '', s.daily_cap),
    target.authorKey
      ? countDrafts(target.workspaceId, `&author_key=eq.${q(target.authorKey)}`, DRAFT_PER_PERSON_DAILY)
      : Promise.resolve(0),
  ]);
  const block = draftBlock({ draftsToday, dailyCap: s.daily_cap, draftsForPersonToday: draftsForPerson });
  if (block) {
    info(`ai_reply ${target.kind} ${target.id}: no draft (${block})`);
    return;
  }

  const draft = await claimDraft(target);
  if (!draft) {
    debug(`ai_reply ${target.kind} ${target.id}: already drafted`);
    return;
  }

  const limit = replyLimit(target.kind, target.platform);
  const [thread, parent] = await Promise.all([loadThread(target), loadParent(target)]);
  const res = await callFunction<CopilotReply>('inbox-copilot', {
    workspace_id: target.workspaceId,
    request_id: draft.id,
    kind: target.kind,
    platform: target.platform,
    author_name: target.authorName ?? '',
    // A review's stars matter as much as its words (a star-only review has none).
    text: typeof target.rating === 'number'
      ? `${target.rating} of 5 stars. ${target.body.trim() || '(No written review, stars only.)'}`
      : target.body,
    thread,
    parent,
    limit,
    instructions: s.instructions ?? '',
  });

  if (!res || !res.ok) {
    await restPatch('ai_reply_drafts', draft.id, {
      status: 'failed',
      reason: String(res?.error ?? 'The AI could not be reached.').slice(0, 300),
    });
    return;
  }

  const reply = String(res.reply ?? '').trim();
  if (res.escalate || !reply) {
    await restPatch('ai_reply_drafts', draft.id, {
      status: 'needs_human',
      reason: String(res.reason ?? 'The AI left this for a person.').slice(0, 300),
      model: res.model ?? null,
    });
    info(`ai_reply ${target.kind} ${target.id}: left for a person (${res.reason ?? 'no reason'})`);
    return;
  }

  await restPatch('ai_reply_drafts', draft.id, {
    status: 'pending',
    draft_text: reply,
    reason: res.reason ? String(res.reason).slice(0, 300) : null,
    model: res.model ?? null,
  });

  if (s.mode !== 'auto') {
    info(`ai_reply ${target.kind} ${target.id}: draft ready`);
    return;
  }
  await autoSend(target, s, draft.id, reply, limit, age);
}

async function autoSend(
  target: TargetContext,
  s: AiReplySettings,
  draftId: string,
  reply: string,
  limit: number,
  age: number,
): Promise<void> {
  const workspace = await loadSettings(target.workspaceId);
  const [sentToday, sentToPerson] = await Promise.all([
    countAuto(target.workspaceId, '', s.daily_cap),
    countAuto(target.workspaceId, `&author_key=eq.${q(target.authorKey)}`, AUTO_PER_PERSON_DAILY),
  ]);
  const block = autoSendBlock({
    dryRun: workspace.dry_run,
    ageMinutes: age,
    replyLength: reply.length,
    limit,
    sentToday,
    dailyCap: s.daily_cap,
    sentToPersonToday: sentToPerson,
  });
  if (block) {
    await restPatch('ai_reply_drafts', draftId, { reason: block });
    info(`ai_reply ${target.kind} ${target.id}: kept as draft (${block})`);
    return;
  }

  let plan = 'free';
  try {
    plan = String((await callRpc<string>('workspace_plan', { p_workspace_id: target.workspaceId })) ?? 'free');
  } catch {
    /* free limits are the safe default */
  }
  const delay = Math.max(AUTO_MIN_DELAY_SECONDS, TIER_LIMITS[replyTier(plan)].minDelaySeconds);
  const runAt = new Date(Date.now() + delay * 1000).toISOString();

  // Mark first, then queue: the job's completion trigger only updates a
  // draft that is 'sending'.
  await restPatch('ai_reply_drafts', draftId, { status: 'sending', auto: true, reason: null });
  const kind = target.kind === 'comment' ? 'reply_comment' : 'send_message';
  const payload =
    target.kind === 'comment'
      ? { channel_id: target.channelId, comment_id: target.id, text: reply }
      : { channel_id: target.channelId, conversation_id: target.conversationId, text: reply };
  try {
    const rows = await rest<{ id: number }[]>('/rest/v1/job_queue?on_conflict=idempotency_key', {
      method: 'POST',
      headers: { Prefer: 'return=representation,resolution=ignore-duplicates' },
      body: JSON.stringify([{
        kind,
        payload: { ...payload, ai_draft_id: draftId, ai_auto: true },
        run_at: runAt,
        idempotency_key: `ai_send:${draftId}`,
      }]),
    });
    if (rows?.[0]?.id) await restPatch('ai_reply_drafts', draftId, { job_id: rows[0].id });
    info(`ai_reply ${target.kind} ${target.id}: auto reply queued via ${kind} at ${runAt}`);
  } catch (e: any) {
    await restPatch('ai_reply_drafts', draftId, {
      status: 'pending',
      auto: false,
      reason: `Could not queue the reply: ${String(e?.message ?? e).slice(0, 160)}`,
    });
  }
}

/* ---------------------------- send-time re-check --------------------------- */

/**
 * Right before an automatic AI reply goes out: is it still right to send?
 * A teammate answering during the delay, the copilot switched off or to draft
 * mode, automations paused, or the comment gone all stop it. A stopped reply
 * goes back to the draft list with the reason, so a person can still send it.
 */
export async function aiAutoSendAllowed(draftId: string): Promise<{ ok: boolean; reason?: string }> {
  const rows = await rest<DraftRow[]>(
    `/rest/v1/ai_reply_drafts?id=eq.${q(draftId)}&select=id,workspace_id,target_kind,target_id,status,draft_text,auto`,
  );
  const draft = rows?.[0];
  if (!draft) return { ok: false, reason: 'Draft no longer exists.' };
  if (draft.status !== 'sending') return { ok: false, reason: `Draft is ${draft.status}.` };

  const back = async (reason: string) => {
    await restPatch('ai_reply_drafts', draft.id, { status: 'pending', auto: false, reason });
    return { ok: false, reason };
  };

  const [s, workspace] = await Promise.all([loadAiSettings(draft.workspace_id), loadSettings(draft.workspace_id)]);
  if (!s?.enabled || s.mode !== 'auto') return back('AI auto-replies were turned off before sending.');
  if (workspace.paused) return back('Automations were paused before sending.');
  if (workspace.dry_run) return back('Automations are in dry-run mode.');

  const target = await loadTarget(draft.target_kind, draft.target_id);
  if (!target) {
    await restPatch('ai_reply_drafts', draft.id, { status: 'dismissed', reason: 'The comment or message is gone or was answered.' });
    return { ok: false, reason: 'Target gone.' };
  }
  if (await humanAlreadyReplied(target)) {
    await restPatch('ai_reply_drafts', draft.id, { status: 'dismissed', reason: 'A teammate replied first.' });
    return { ok: false, reason: 'A teammate replied first.' };
  }
  return { ok: true };
}

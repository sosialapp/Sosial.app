/**
 * Zap guardrails and decision checks (docs/zap-plan.md, Phase 2).
 *
 * Pure: no network, no clock unless passed in, so every rule is unit-tested
 * (zapGuard.test.ts). zap.ts gathers the facts and calls these before and
 * after the AI; the AI only ever picks from the menu in readDecision().
 */
import { matchesKeyword } from './autoReply';

export type ZapSkill = 'conversations' | 'posting' | 'performance' | 'automation' | 'report';
export type Autonomy = 'off' | 'suggest' | 'approve' | 'auto';
export type ZapIntent = 'question' | 'praise' | 'complaint' | 'buying' | 'booking' | 'support' | 'spam' | 'other';
export type ZapAction = 'reply' | 'handover' | 'skip';

const AUTONOMY: readonly Autonomy[] = ['off', 'suggest', 'approve', 'auto'];
const INTENTS: readonly ZapIntent[] = ['question', 'praise', 'complaint', 'buying', 'booking', 'support', 'spam', 'other'];

/**
 * Phase 4: Zap acts, but only through the SQL send path (p300 zap_decide,
 * zap_auto_send, zap_auto_post): a reply_comment / send_message job or a
 * normal scheduled post. Every reply and DM is re-checked right before it
 * goes out (zapSendCheck below, called from sync.ts).
 */
export const ZAP_CAN_ACT = true;

/** Autopilot waits this long before a reply goes out (seconds), so it reads
 *  like a person and a teammate can still step in or press Undo. */
export const ZAP_AUTO_DELAY_MIN = 60;
export const ZAP_AUTO_DELAY_MAX = 240;

/** A delay in [min, max], stable for one seed (a retried job keeps its slot). */
export function autoDelaySeconds(seed: string): number {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return ZAP_AUTO_DELAY_MIN + (h % (ZAP_AUTO_DELAY_MAX - ZAP_AUTO_DELAY_MIN + 1));
}

/**
 * Right before a Zap reply or DM goes out: send it, or what to do instead.
 * A person approved it: only a removed target or a teammate answering first
 * stop it. Autopilot: Zap paused or off, or autopilot switched off for this
 * channel, also hand it back to the feed for a person.
 */
export function zapSendCheck(input: {
  status: string;
  auto: boolean;
  zapOn: boolean;
  autonomy: Autonomy;
  targetExists: boolean;
  answered: boolean;
}): { send: true } | { send: false; status: 'proposed' | 'expired' | 'skipped' | null; reason: string } {
  if (input.status !== 'approved') return { send: false, status: null, reason: `It is ${input.status} now.` };
  if (!input.targetExists) return { send: false, status: 'expired', reason: 'The comment or message is gone.' };
  if (input.answered) return { send: false, status: 'skipped', reason: 'A teammate replied first.' };
  if (input.auto && !input.zapOn) {
    return { send: false, status: 'proposed', reason: 'Zap was paused before sending. Approve it to send.' };
  }
  if (input.auto && input.autonomy !== 'auto') {
    return { send: false, status: 'proposed', reason: 'Autopilot was switched off before sending. Approve it to send.' };
  }
  return { send: true };
}

/** Never answer anything older than this (a first sync imports a backlog). */
export const ZAP_MAX_AGE_MINUTES = 24 * 60;
/** Proposals for one person per rolling day, at most (bot-loop and spam guard). */
export const ZAP_PER_PERSON_DAILY = 10;

/** What a workspace's autonomy settings say for this skill on this channel.
 *  Missing: suggest (never acts). Anything unrecognised: off. */
export function autonomyFor(autonomy: unknown, skill: ZapSkill, channelId: string | null): Autonomy {
  const bySkill = autonomy && typeof autonomy === 'object' ? (autonomy as Record<string, unknown>)[skill] : undefined;
  if (bySkill === undefined || bySkill === null) return 'suggest';
  if (typeof bySkill === 'string') return (AUTONOMY as readonly string[]).includes(bySkill) ? (bySkill as Autonomy) : 'off';
  if (typeof bySkill !== 'object') return 'off';
  const map = bySkill as Record<string, unknown>;
  const v = (channelId && map[channelId] !== undefined ? map[channelId] : map['*']) ?? 'suggest';
  return typeof v === 'string' && (AUTONOMY as readonly string[]).includes(v) ? (v as Autonomy) : 'off';
}

export interface ZapGuardrails {
  bannedWords: string[];
  perPersonDaily: number;
}

/** zap_settings.guardrails, cleaned: at most 100 banned words, a per-person
 *  cap between 1 and ZAP_PER_PERSON_DAILY. */
export function readGuardrails(raw: unknown): ZapGuardrails {
  const g = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const bannedWords = (Array.isArray(g.banned_words) ? g.banned_words : [])
    .filter((w): w is string => typeof w === 'string')
    .map((w) => w.trim())
    .filter((w) => w.length > 0 && w.length <= 60)
    .slice(0, 100);
  const n = Number(g.max_per_person_daily);
  const perPersonDaily = Number.isFinite(n) && n >= 1 ? Math.min(Math.floor(n), ZAP_PER_PERSON_DAILY) : ZAP_PER_PERSON_DAILY;
  return { bannedWords, perPersonDaily };
}

/** The first banned word or phrase the text contains (whole words), or null. */
export function bannedWordHit(text: string, words: string[]): string | null {
  for (const w of words) {
    if (matchesKeyword(text, w, 'word')) return w;
  }
  return null;
}

/**
 * Why Zap must not look at this message at all, or null when it may. The
 * order matters only for which reason gets logged.
 */
export function zapBlock(input: {
  provider: string;
  canReply: boolean;
  ageMinutes: number;
  someoneElsesThread: boolean;
  humanReplied: boolean;
  echoOfOurReply: boolean;
  proposalsForPersonToday: number;
  perPersonDaily: number;
}): string | null {
  // X bills every API call; Zap stays off it until X credits launch.
  if (input.provider === 'x') return 'X is not handled by Zap until X credits launch.';
  if (!input.canReply) return `Replies are not possible on ${input.provider}.`;
  if (input.ageMinutes > ZAP_MAX_AGE_MINUTES) return 'Older than 24 hours.';
  if (input.someoneElsesThread) return "A reply inside someone else's thread.";
  if (input.humanReplied) return 'A teammate already answered.';
  if (input.echoOfOurReply) return 'Looks like an automated echo of our own reply (loop guard).';
  if (input.proposalsForPersonToday >= input.perPersonDaily) {
    return `Already ${input.perPersonDaily} Zap proposals for this person today.`;
  }
  return null;
}

export interface ZapDecision {
  action: ZapAction;
  reply: string;
  reason: string;
  intent: ZapIntent;
}

/** Em and en dashes out, the way the rest of Sosial writes. */
export function stripDashes(text: string): string {
  return text.replace(/\s*[—–]\s*/g, ', ').replace(/,\s*,/g, ',').trim();
}

/**
 * The AI's answer, checked. Anything outside the menu fails; a reply that is
 * empty, too long or uses a banned word becomes a handover so a person sees it.
 */
export function readDecision(
  raw: unknown,
  limit: number,
  bannedWords: string[],
): { ok: true; decision: ZapDecision } | { ok: false; reason: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, reason: 'The AI sent back nothing usable.' };
  const r = raw as Record<string, unknown>;
  const action = r.action;
  if (action !== 'reply' && action !== 'handover' && action !== 'skip') {
    return { ok: false, reason: 'The AI picked an action outside the menu.' };
  }
  const intent = (INTENTS as readonly unknown[]).includes(r.intent) ? (r.intent as ZapIntent) : 'other';
  const reason = typeof r.reason === 'string' ? r.reason.trim().slice(0, 300) : '';
  const reply = typeof r.reply === 'string' ? stripDashes(r.reply) : '';

  if (action !== 'reply') {
    return { ok: true, decision: { action, reply: '', reason: reason || (action === 'skip' ? 'Spam.' : 'Needs a person.'), intent } };
  }
  const handover = (why: string): { ok: true; decision: ZapDecision } => ({
    ok: true,
    decision: { action: 'handover', reply: '', reason: why, intent },
  });
  if (!reply) return handover('The AI wrote an empty reply.');
  if (reply.length > limit) return handover(`The reply was over the ${limit} character limit.`);
  const hit = bannedWordHit(reply, bannedWords);
  if (hit) return handover(`The reply used a banned word ("${hit}").`);
  return { ok: true, decision: { action: 'reply', reply, reason, intent } };
}

/** Which monthly Zap allowance a message uses, and its idempotent request id:
 *  every comment reply counts; a DM conversation counts once a month. */
export function usageFor(
  target: { kind: 'comment' | 'message'; id: string; conversationId: string | null },
  now: Date = new Date(),
): { kind: 'reply' | 'conversation'; requestId: string } {
  if (target.kind === 'comment') return { kind: 'reply', requestId: `zap:reply:${target.id}` };
  const month = now.toISOString().slice(0, 7);
  return { kind: 'conversation', requestId: `zap:conv:${target.conversationId ?? target.id}:${month}` };
}

/** Rough tokens and our cost for one call (about 4 characters a token; the
 *  default model's $0.10 in and $0.50 out per million tokens). Zero cost on
 *  the workspace's own key. */
export function estimateCost(inChars: number, outChars: number, byo: boolean): {
  tokensIn: number;
  tokensOut: number;
  costMicros: number;
} {
  const tokensIn = Math.ceil(Math.max(0, inChars) / 4);
  const tokensOut = Math.ceil(Math.max(0, outChars) / 4);
  const costMicros = byo ? 0 : Math.ceil(tokensIn * 0.1 + tokensOut * 0.5);
  return { tokensIn, tokensOut, costMicros };
}


import { ruleTextProblem } from './ruleCards';

/**
 * Try-it chat (Zap setup, Phase 4): what zap-agent answered to a test
 * message, checked the way the worker checks a real one (apps/worker/src
 * zapGuard.readDecision and zapSkills.factProblem): an unknown price or
 * link, a link in public or a leftover blank turns the reply into a
 * handover, and a banned word blocks it.
 */
export interface TryResult {
  action: 'reply' | 'handover' | 'skip';
  reply: string;
  reason: string;
  intent: string;
}

const INTENTS = ['question', 'praise', 'complaint', 'buying', 'booking', 'support', 'spam', 'other'];

const words = (t: string) => t.toLowerCase().normalize('NFKC');

export function readTryReply(
  res: { action?: unknown; reply?: unknown; reason?: unknown; intent?: unknown } | null,
  opts: { known: string; isPublic: boolean; limit: number; bannedWords: string[] },
): TryResult | null {
  if (!res) return null;
  const action = res.action === 'reply' || res.action === 'handover' || res.action === 'skip' ? res.action : null;
  if (!action) return null;
  const intent = typeof res.intent === 'string' && INTENTS.includes(res.intent) ? res.intent : 'other';
  const reason = typeof res.reason === 'string' ? res.reason.trim().slice(0, 300) : '';
  // Same as the worker: no dashes in what Zap writes.
  const reply = typeof res.reply === 'string' ? res.reply.replace(/\s*[\u2014\u2013]\s*/g, ', ').trim() : '';
  if (action !== 'reply') return { action, reply: '', reason, intent };
  if (!reply) return { action: 'handover', reply: '', reason: 'Zap had nothing to say.', intent };
  if (reply.length > opts.limit) return { action: 'handover', reply: '', reason: `The reply was longer than ${opts.limit} characters.`, intent };
  const hit = opts.bannedWords.find((w) => new RegExp(`(?<![\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'iu').test(words(reply)));
  if (hit) return { action: 'handover', reply: '', reason: `It used "${hit}", which you banned.`, intent };
  const problem = ruleTextProblem(reply, opts.known, opts.isPublic);
  if (problem) return { action: 'handover', reply: '', reason: problem, intent };
  return { action, reply, reason, intent };
}

/**
 * The Zap preview (docs/zap-plan.md, Phase 6, migration p304). A workspace
 * that may see Zap but whose plan doesn't include it gets a cheap look at
 * what Zap would handle: each incoming comment or DM nobody's keyword rule
 * answered is sorted by intent (one tiny AI call), up to the month's cap set
 * in zap_config. Nothing is drafted or sent. The Zap page shows the result as
 * the upsell. Errors never stop the copilot that runs after this.
 */
import { callFunction, callRpc } from './db';
import { debug, info } from './logger';
import { estimateCost } from './zapGuard';
import type { TargetContext } from './autoReply';

/** Older messages are history, not something Zap would answer now. */
export const PREVIEW_MAX_AGE_MIN = 72 * 60;

export function previewWorthy(t: Pick<TargetContext, 'body' | 'createdAt'>, now = Date.now()): boolean {
  const text = (t.body ?? '').trim();
  if (text.length < 2) return false;
  const at = Date.parse(t.createdAt);
  if (Number.isFinite(at) && now - at > PREVIEW_MAX_AGE_MIN * 60_000) return false;
  return true;
}

export async function zapPreview(target: TargetContext): Promise<void> {
  if (!previewWorthy(target)) return;
  const kind = target.kind === 'comment' ? 'comment' : 'message';
  let id: string | null = null;
  try {
    id = await callRpc<string | null>('zap_preview_claim', {
      p_workspace_id: target.workspaceId,
      p_kind: kind,
      p_target_id: target.id,
      p_channel_id: target.channelId || null,
      p_provider: target.platform,
      p_author: target.authorName ?? target.participantName ?? '',
      p_preview: target.body.slice(0, 300),
    });
  } catch (e: any) {
    debug(`zap preview ${target.id}: claim failed (${String(e?.message ?? e).slice(0, 120)})`);
    return;
  }
  if (!id) return; // not in preview, cap reached or already counted

  let intent = 'other';
  let costMicros = 0;
  try {
    const res = await callFunction<{ ok?: boolean; intent?: string; prompt_chars?: number; byo?: boolean }>(
      'zap-agent',
      { task: 'intent', workspace_id: target.workspaceId, kind, text: target.body.slice(0, 1000) },
      25_000,
    );
    if (res?.ok) {
      intent = String(res.intent ?? 'other');
      costMicros = estimateCost(Number(res.prompt_chars) || target.body.length + 600, 20, res.byo === true).costMicros;
    }
  } catch (e: any) {
    debug(`zap preview ${target.id}: intent failed (${String(e?.message ?? e).slice(0, 120)})`);
  }
  try {
    await callRpc('zap_preview_set', { p_id: id, p_intent: intent, p_cost_micros: costMicros });
    info(`zap preview ${target.workspaceId} ${kind} ${target.id}: ${intent}`);
  } catch (e: any) {
    debug(`zap preview ${target.id}: save failed (${String(e?.message ?? e).slice(0, 120)})`);
  }
}

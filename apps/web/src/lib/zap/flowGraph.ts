/**
 * The Zap canvas (Phase 7): auto-reply rules drawn as flows, n8n style.
 * Each rule is one row: where (channel, comments or messages) → when (its
 * keywords) → what (reply, DM, or both). Rule drafts Zap made in the chat
 * are drawn dashed until saved. Everything a rule doesn't match goes to Zap
 * itself (its autonomy level), drawn last. Pure, so it can be tested.
 */
import type { AutoReplyRule } from '@/lib/autoReply';

export type FlowNodeKind = 'trigger' | 'keywords' | 'reply' | 'dm' | 'zap';

export interface FlowNode {
  id: string;
  kind: FlowNodeKind;
  title: string;
  body: string;
  /** the rule it belongs to (saved rule id or zap_actions id of a draft) */
  ruleId: string | null;
  draft: boolean;
  state: 'live' | 'test' | 'off' | 'draft' | 'zap';
  x: number;
  y: number;
}

export interface FlowEdge { id: string; source: string; target: string; dashed: boolean }

export type FlowRule = Pick<AutoReplyRule, 'name' | 'scope' | 'channel_id' | 'keywords' | 'keyword_mode' | 'reply_text' | 'comment_action' | 'dm_text'> & {
  id: string;
  enabled: boolean;
  dry_run: boolean;
};

export interface FlowInput {
  rules: FlowRule[];
  /** proposed rule cards (zap_actions kind 'rule'), id = the action id */
  drafts: FlowRule[];
  channelLabel: (id: string | null) => string;
  /** Zap's level for conversations on every channel by default */
  zapLevel: 'off' | 'approve' | 'auto';
}

export const COL = { trigger: 0, keywords: 280, action: 560 } as const;
export const ROW = 150;

const short = (s: string | null | undefined, n = 90) => {
  const t = (s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

const SCOPE: Record<string, string> = { comments: 'Comments', messages: 'Messages', both: 'Comments and messages' };
const LEVEL: Record<string, string> = { off: 'Off: nothing is answered', approve: 'Ask me: Zap drafts, you approve', auto: 'Autopilot: Zap answers alone' };

export function ruleState(r: FlowRule, draft: boolean): FlowNode['state'] {
  if (draft) return 'draft';
  if (!r.enabled) return 'off';
  return r.dry_run ? 'test' : 'live';
}

export function buildFlow(input: FlowInput): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];
  const all = [...input.rules.map((r) => ({ r, draft: false })), ...input.drafts.map((r) => ({ r, draft: true }))];
  all.forEach(({ r, draft }, i) => {
    const y = i * ROW;
    const state = ruleState(r, draft);
    const p = `${draft ? 'd' : 'r'}:${r.id}`;
    const base = { ruleId: r.id, draft, state };
    nodes.push({ ...base, id: `${p}:trigger`, kind: 'trigger', title: SCOPE[r.scope] ?? 'Comments', body: input.channelLabel(r.channel_id), x: COL.trigger, y });
    const kw = r.keywords ?? [];
    nodes.push({
      ...base, id: `${p}:keywords`, kind: 'keywords',
      title: kw.length ? (r.keyword_mode === 'all' ? 'Contains all of' : 'Contains any of') : 'Any text',
      body: kw.length ? short(kw.join(', ')) : 'Every one',
      x: COL.keywords, y,
    });
    edges.push({ id: `${p}:e1`, source: `${p}:trigger`, target: `${p}:keywords`, dashed: draft });
    const isComments = r.scope !== 'messages';
    const action = isComments ? r.comment_action : 'reply';
    if (action !== 'dm') {
      nodes.push({ ...base, id: `${p}:reply`, kind: 'reply', title: `${r.name ? short(r.name, 40) + ': ' : ''}Reply`, body: short(r.reply_text), x: COL.action, y: action === 'both' ? y - 32 : y });
      edges.push({ id: `${p}:e2`, source: `${p}:keywords`, target: `${p}:reply`, dashed: draft });
    }
    if (isComments && action !== 'reply') {
      nodes.push({ ...base, id: `${p}:dm`, kind: 'dm', title: `${action === 'dm' && r.name ? short(r.name, 40) + ': ' : ''}DM the commenter`, body: short(r.dm_text || r.reply_text), x: COL.action, y: action === 'both' ? y + 40 : y });
      edges.push({ id: `${p}:e3`, source: `${p}:keywords`, target: `${p}:dm`, dashed: draft });
    }
  });
  const y = all.length * ROW + (all.length ? 20 : 0);
  nodes.push({ id: 'zap:trigger', kind: 'trigger', title: 'Anything no rule answers', body: 'Comments and messages on every channel', ruleId: null, draft: false, state: 'zap', x: COL.trigger, y });
  nodes.push({ id: 'zap:zap', kind: 'zap', title: 'Zap', body: LEVEL[input.zapLevel] ?? LEVEL.approve, ruleId: null, draft: false, state: 'zap', x: COL.keywords, y });
  edges.push({ id: 'zap:e', source: 'zap:trigger', target: 'zap:zap', dashed: input.zapLevel === 'off' });
  return { nodes, edges };
}

/** A proposed rule card's payload → the rule shape the canvas draws. */
export function draftRule(actionId: string, payload: Record<string, unknown> | null | undefined): FlowRule | null {
  const r = (payload?.rule ?? null) as Record<string, unknown> | null;
  if (!r || typeof r !== 'object') return null;
  const scope = r.scope === 'messages' || r.scope === 'both' ? r.scope : 'comments';
  const ca = r.comment_action === 'dm' || r.comment_action === 'both' ? r.comment_action : 'reply';
  return {
    id: actionId,
    name: String(r.name ?? 'Draft rule'),
    scope,
    channel_id: typeof r.channel_id === 'string' ? r.channel_id : null,
    keywords: Array.isArray(r.keywords) ? r.keywords.map(String) : [],
    keyword_mode: r.keyword_mode === 'all' ? 'all' : 'any',
    reply_text: String(r.reply_text ?? ''),
    comment_action: ca,
    dm_text: typeof r.dm_text === 'string' ? r.dm_text : null,
    enabled: true,
    dry_run: true,
  };
}

'use client';

import '@xyflow/react/dist/style.css';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Background, Controls, Handle, Position, ReactFlow, applyNodeChanges,
  type Edge, type Node, type NodeChange, type NodeProps,
} from '@xyflow/react';
import { channelLabel, type AutoReplyChannel, type AutoReplyRule } from '@/lib/autoReply';
import { buildFlow, draftRule, type FlowNode, type FlowRule } from '@/lib/zap/flowGraph';
import type { ZapActionRow } from '@/lib/zap/feed';

type BoxData = FlowNode & Record<string, unknown>;

const TONE: Record<FlowNode['state'], string> = {
  live: 'border-[#1F6B43]/40 bg-card',
  test: 'border-[#B07D00]/50 bg-card',
  off: 'border-line bg-paper opacity-60',
  draft: 'border-dashed border-accent bg-card',
  zap: 'border-[#F5B700] bg-[#FFF6DB]',
};
const BADGE: Record<FlowNode['state'], string> = { live: 'Live', test: 'Test mode', off: 'Off', draft: 'Draft from chat', zap: '' };
const ICON: Record<FlowNode['kind'], string> = { trigger: 'When', keywords: 'If', reply: 'Then', dm: 'Then', zap: 'Then' };

function Box({ data, selected }: NodeProps<Node<BoxData>>) {
  return (
    <div className={`w-[230px] rounded-2xl border-2 px-3 py-2 text-left shadow-sm ${TONE[data.state]} ${selected ? 'ring-2 ring-accent/60' : ''}`}>
      {data.kind !== 'trigger' ? <Handle type="target" position={Position.Left} /> : null}
      <div className="flex items-center gap-1.5">
        <span className="text-[10px] font-extrabold uppercase tracking-wider text-muted">{ICON[data.kind]}</span>
        {data.kind === 'trigger' && BADGE[data.state] ? (
          <span className="ml-auto rounded-full bg-paper px-1.5 text-[10px] font-bold text-soft">{BADGE[data.state]}</span>
        ) : null}
      </div>
      <p className="text-xs font-extrabold leading-tight">{data.title}</p>
      <p className="mt-0.5 line-clamp-3 text-[11px] text-soft">{data.body}</p>
      {data.kind === 'trigger' || data.kind === 'keywords' ? <Handle type="source" position={Position.Right} /> : null}
    </div>
  );
}

const nodeTypes = { box: Box };

/**
 * The auto-reply rules as flows (Phase 7). Drag boxes around (kept on this
 * device), click one to edit its rule. Drafts from the chat are dashed:
 * save them as test rules or dismiss them here.
 */
export default function ZapCanvas({
  workspaceId,
  actions,
  zapLevel,
  canManage,
  onDecide,
  focus,
}: {
  workspaceId: string;
  actions: ZapActionRow[];
  zapLevel: 'off' | 'approve' | 'auto';
  canManage: boolean;
  onDecide: (id: string, what: 'approve' | 'dismiss') => Promise<void>;
  /** action ids to select first (drafts the chat just made) */
  focus?: string[];
}) {
  const [rules, setRules] = useState<AutoReplyRule[] | null>(null);
  const [channels, setChannels] = useState<AutoReplyChannel[]>([]);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<string | null>(focus?.[0] ?? null);
  const storeKey = `zap-canvas:${workspaceId}`;

  const load = useCallback(async () => {
    const r = await fetch('/api/automations', { cache: 'no-store' });
    const j = (await r.json().catch(() => null)) as { rules?: AutoReplyRule[]; channels?: AutoReplyChannel[]; error?: string } | null;
    if (!r.ok || !j?.rules) {
      setError(j?.error ?? 'Could not load your rules.');
      return;
    }
    setRules(j.rules);
    setChannels(j.channels ?? []);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const drafts = useMemo(
    () => actions.filter((a) => a.kind === 'rule' && a.status === 'proposed').map((a) => draftRule(a.id, a.payload)).filter((r): r is FlowRule => !!r),
    [actions],
  );
  const graph = useMemo(() => {
    if (!rules) return null;
    const byId = new Map(channels.map((c) => [c.id, c]));
    return buildFlow({
      rules: rules as FlowRule[],
      drafts,
      channelLabel: (id) => {
        const c = id ? byId.get(id) : undefined;
        return c ? channelLabel(c) : 'All channels';
      },
      zapLevel,
    });
  }, [rules, drafts, channels, zapLevel]);

  const [nodes, setNodes] = useState<Node<BoxData>[]>([]);
  useEffect(() => {
    if (!graph) return;
    let saved: Record<string, { x: number; y: number }> = {};
    try {
      saved = JSON.parse(window.localStorage.getItem(storeKey) ?? '{}');
    } catch {
      saved = {};
    }
    setNodes(graph.nodes.map((n) => ({ id: n.id, type: 'box', position: saved[n.id] ?? { x: n.x, y: n.y }, data: n as BoxData })));
  }, [graph, storeKey]);
  const edges: Edge[] = useMemo(
    () => (graph?.edges ?? []).map((e) => ({ id: e.id, source: e.source, target: e.target, animated: e.dashed, style: e.dashed ? { strokeDasharray: '6 4' } : undefined })),
    [graph],
  );

  const onNodesChange = useCallback(
    (changes: NodeChange<Node<BoxData>>[]) =>
      setNodes((ns) => {
        const next = applyNodeChanges(changes, ns);
        if (changes.some((c) => c.type === 'position' && !c.dragging)) {
          window.localStorage.setItem(storeKey, JSON.stringify(Object.fromEntries(next.map((n) => [n.id, n.position]))));
        }
        return next;
      }),
    [storeKey],
  );

  const pickedNode = nodes.find((n) => n.data.ruleId === selected)?.data;
  const pickedRule = pickedNode && !pickedNode.draft ? rules?.find((r) => r.id === pickedNode.ruleId) ?? null : null;
  const pickedDraft = pickedNode?.draft ? drafts.find((d) => d.id === pickedNode.ruleId) ?? null : null;

  if (error) return <p className="rounded-2xl bg-[#FBE9E7] px-4 py-3 text-sm font-semibold text-[#9F2F2D]">{error}</p>;
  if (!graph) return <p className="text-sm text-muted">Loading your flows…</p>;

  return (
    <div className="flex h-full min-h-[520px] flex-col gap-3">
      <div className="relative min-h-[420px] flex-1 overflow-hidden rounded-3xl border border-line bg-paper">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onNodeClick={(_, n) => setSelected((n.data as BoxData).ruleId)}
          onPaneClick={() => setSelected(null)}
          nodesConnectable={false}
          fitView
          fitViewOptions={{ padding: 0.15 }}
          minZoom={0.3}
          proOptions={{ hideAttribution: true }}
        >
          <Background gap={20} />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
      {pickedRule ? (
        <RuleEditor key={pickedRule.id} rule={pickedRule} canManage={canManage} onSaved={load} />
      ) : pickedDraft ? (
        <div className="rounded-3xl border border-dashed border-accent bg-card p-4 text-sm">
          <p className="font-extrabold">Draft: {pickedDraft.name}</p>
          <p className="mt-1 text-xs text-muted">Zap made this from your chat. Saved rules start in test mode: they log what they would send until you switch them live in Automation.</p>
          {canManage ? (
            <div className="mt-3 flex gap-2">
              <button type="button" className="btn btn-primary btn-sm" onClick={async () => { await onDecide(pickedDraft.id, 'approve'); setSelected(null); await load(); }}>
                Save as test rule
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={async () => { await onDecide(pickedDraft.id, 'dismiss'); setSelected(null); }}>
                Dismiss
              </button>
            </div>
          ) : null}
        </div>
      ) : (
        <p className="text-xs text-muted">
          Click a box to edit its rule. Drag boxes to tidy up. Flows here are keyword rules: a comment or message that contains words gets a reply, a DM, or both.
          Everything else goes to Zap.
        </p>
      )}
    </div>
  );
}

function RuleEditor({ rule, canManage, onSaved }: { rule: AutoReplyRule; canManage: boolean; onSaved: () => Promise<void> }) {
  const [r, setR] = useState(rule);
  const [keywords, setKeywords] = useState(rule.keywords.join(', '));
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const input = 'w-full rounded-xl border border-line bg-paper px-3 py-2 text-sm text-ink disabled:opacity-60';
  const comments = r.scope !== 'messages';

  const save = async () => {
    setSaving(true);
    setMsg(null);
    try {
      const res = await fetch('/api/automations', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...r, keywords: keywords.split(',').map((k) => k.trim()).filter(Boolean) }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error ?? 'Could not save.');
      setMsg({ ok: true, text: 'Saved.' });
      await onSaved();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'Could not save.' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-2 rounded-3xl border border-line bg-card p-4 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <input value={r.name} disabled={!canManage} maxLength={80} onChange={(e) => setR({ ...r, name: e.target.value })} className={`${input} max-w-xs font-bold`} />
        <label className="flex items-center gap-1.5 text-xs font-bold">
          <input type="checkbox" checked={r.enabled} disabled={!canManage} onChange={(e) => setR({ ...r, enabled: e.target.checked })} /> On
        </label>
        <label className="flex items-center gap-1.5 text-xs font-bold">
          <input type="checkbox" checked={r.dry_run} disabled={!canManage} onChange={(e) => setR({ ...r, dry_run: e.target.checked })} /> Test mode (send nothing)
        </label>
      </div>
      <label className="block text-xs font-bold text-muted">
        When it contains (comma between words)
        <input value={keywords} disabled={!canManage} onChange={(e) => setKeywords(e.target.value)} className={`${input} mt-1`} />
      </label>
      {comments ? (
        <label className="block text-xs font-bold text-muted">
          Then
          <select value={r.comment_action} disabled={!canManage} onChange={(e) => setR({ ...r, comment_action: e.target.value as AutoReplyRule['comment_action'] })} className={`${input} mt-1`}>
            <option value="reply">Reply in public</option>
            <option value="dm">DM the commenter</option>
            <option value="both">Reply and DM</option>
          </select>
        </label>
      ) : null}
      {!comments || r.comment_action !== 'dm' ? (
        <label className="block text-xs font-bold text-muted">
          Reply
          <textarea value={r.reply_text} disabled={!canManage} rows={2} onChange={(e) => setR({ ...r, reply_text: e.target.value })} className={`${input} mt-1`} />
        </label>
      ) : null}
      {comments && r.comment_action !== 'reply' ? (
        <label className="block text-xs font-bold text-muted">
          DM
          <textarea
            value={r.comment_action === 'dm' ? r.reply_text : r.dm_text ?? ''}
            disabled={!canManage}
            rows={2}
            onChange={(e) => setR(r.comment_action === 'dm' ? { ...r, reply_text: e.target.value } : { ...r, dm_text: e.target.value })}
            className={`${input} mt-1`}
          />
        </label>
      ) : null}
      {canManage ? (
        <div className="flex items-center gap-3">
          <button type="button" disabled={saving} className="btn btn-primary btn-sm" onClick={save}>
            Save rule
          </button>
          {msg ? <span className={`text-xs font-semibold ${msg.ok ? 'text-[#1F6B43]' : 'text-[#9F2F2D]'}`}>{msg.text}</span> : null}
        </div>
      ) : null}
    </div>
  );
}

import { describe, expect, it } from 'vitest';
import { buildFlow, draftRule, type FlowRule } from './flowGraph';

const rule = (p: Partial<FlowRule>): FlowRule => ({
  id: 'r1', name: 'Price', scope: 'comments', channel_id: 'c1', keywords: ['price', 'how much'], keyword_mode: 'any',
  reply_text: 'Sent you a DM!', comment_action: 'both', dm_text: 'Here is the link', enabled: true, dry_run: false, ...p,
});

describe('buildFlow', () => {
  it('draws a rule as where → when → what, with both reply and DM', () => {
    const g = buildFlow({ rules: [rule({})], drafts: [], channelLabel: (id) => (id ? 'Instagram @bloom' : 'All channels'), zapLevel: 'approve' });
    const kinds = g.nodes.filter((n) => n.ruleId === 'r1').map((n) => n.kind);
    expect(kinds).toEqual(['trigger', 'keywords', 'reply', 'dm']);
    expect(g.nodes.find((n) => n.kind === 'trigger')?.body).toBe('Instagram @bloom');
    expect(g.nodes.find((n) => n.kind === 'keywords')?.body).toBe('price, how much');
    expect(g.edges.filter((e) => e.id.startsWith('r:r1'))).toHaveLength(3);
    expect(g.nodes.at(-1)).toMatchObject({ kind: 'zap', body: 'Ask me: Zap drafts, you approve' });
  });

  it('messages only reply; a DM-only comment rule has no reply node; drafts are dashed', () => {
    const g = buildFlow({
      rules: [rule({ id: 'm', scope: 'messages', comment_action: 'dm' }), rule({ id: 'd', comment_action: 'dm', enabled: false })],
      drafts: [rule({ id: 'a1', comment_action: 'reply' })],
      channelLabel: () => 'x', zapLevel: 'off',
    });
    expect(g.nodes.filter((n) => n.ruleId === 'm').map((n) => n.kind)).toEqual(['trigger', 'keywords', 'reply']);
    expect(g.nodes.filter((n) => n.ruleId === 'd').map((n) => n.kind)).toEqual(['trigger', 'keywords', 'dm']);
    expect(g.nodes.find((n) => n.ruleId === 'd')?.state).toBe('off');
    expect(g.nodes.filter((n) => n.ruleId === 'a1').every((n) => n.draft && n.state === 'draft')).toBe(true);
    expect(g.edges.filter((e) => e.id.startsWith('d:a1')).every((e) => e.dashed)).toBe(true);
    expect(g.edges.find((e) => e.id === 'zap:e')?.dashed).toBe(true);
  });

  it('reads a draft card payload', () => {
    expect(draftRule('x', { rule: { name: 'Hours', keywords: ['open'], reply_text: 'We open at 9', scope: 'weird' } })).toMatchObject({
      id: 'x', name: 'Hours', scope: 'comments', comment_action: 'reply', keywords: ['open'], dry_run: true,
    });
    expect(draftRule('x', {})).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import { DEFAULT_RULE } from '@/lib/autoReply';
import type { ChatEvent } from './chat';
import type { ZapActionRow } from './feed';
import { chatsByDay, flowDraft, readEvents, replacedDrafts, stillDrafting, type FlowDraft } from './talk';

const draft = (id: string, keywords: string[], over: Partial<FlowDraft['rule']> = {}): FlowDraft => ({
  id, state: 'open', choosePosts: false, rule: { ...DEFAULT_RULE, channel_id: 'c1', keywords, ...over },
});

describe('flowDraft', () => {
  it('reads the state from the action and skips other kinds', () => {
    const a = { id: 'a', kind: 'rule', status: 'proposed', payload: { rule: DEFAULT_RULE, posts: 'choose' } };
    expect(flowDraft(a)).toMatchObject({ state: 'open', choosePosts: true });
    expect(flowDraft({ ...a, status: 'done' })?.state).toBe('on');
    expect(flowDraft({ ...a, status: 'rejected' })?.state).toBe('gone');
    expect(flowDraft({ ...a, kind: 'post' })).toBeNull();
    expect(flowDraft(undefined)).toBeNull();
  });
});

it('replaces only the same open flow', () => {
  const old = [draft('1', ['Price']), draft('2', ['link']), draft('3', ['price'], { channel_id: 'c2' }), { ...draft('4', ['price']), state: 'on' as const }];
  expect(replacedDrafts(old, [draft('9', ['price', 'cost'])]).map((d) => d.id)).toEqual(['1']);
});

it('waits for posts until they are all there or it took too long', () => {
  const now = Date.parse('2026-12-28T10:01:00Z');
  const m = { id: 'm', chat_id: 'c', role: 'zap' as const, text: '', cards: [{ type: 'posts' as const, count: 1, brief: 'x' }], created_at: '2026-12-28T10:00:00Z' };
  const post = { id: 'p', kind: 'post', status: 'proposed', payload: { chat_message_id: 'm' }, created_at: '' } as unknown as ZapActionRow;
  expect(stillDrafting(m, {}, now)).toBe(true);
  expect(stillDrafting(m, { p: post }, now)).toBe(false);
  expect(stillDrafting(m, {}, now + 600_000)).toBe(false);
});

it('groups past chats by day', () => {
  const now = new Date(2026, 11, 28, 9);
  const at = (d: number, h: number) => new Date(2026, 11, d, h).toISOString();
  const chats = [{ id: 'a', title: 'A', updated_at: at(28, 1) }, { id: 'b', title: 'B', updated_at: at(27, 23) }, { id: 'c', title: 'C', updated_at: at(20, 5) }];
  expect(chatsByDay(chats, now).map((g) => [g.day, g.chats.map((c) => c.id)])).toEqual([['today', ['a']], ['yesterday', ['b']], ['earlier', ['c']]]);
  expect(chatsByDay([], now)).toEqual([]);
});

it('reads lines that arrive in pieces, also inside a letter', async () => {
  const bytes = new TextEncoder().encode('{"t":"step","name":"think"}\n{"t":"error","error":"olé"}\n');
  const cut = bytes.length - 4; // in the middle of é
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(bytes.slice(0, 10));
      c.enqueue(bytes.slice(10, cut));
      c.enqueue(bytes.slice(cut));
      c.close();
    },
  });
  const got: ChatEvent[] = [];
  await readEvents(body, (e) => got.push(e));
  expect(got).toEqual([{ t: 'step', name: 'think' }, { t: 'error', error: 'olé' }]);
});

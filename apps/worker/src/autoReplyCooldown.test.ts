import { beforeEach, describe, expect, it, vi } from 'vitest';

// One person writes twice. The ledger is faked by applying the query's own
// filters, so the test fails if the cooldown stops looking at the rule.
const state = vi.hoisted(() => ({
  body: '',
  author: 'ana',
  events: [] as Record<string, any>[],
}));
const rule = (id: string, keyword: string, cooldown = 1440) => ({
  id, workspace_id: 'ws', name: id, enabled: true, dry_run: false, scope: 'comments', channel_id: 'ch', match_mode: 'word', keywords: [keyword],
  keyword_mode: 'any', reply_text: `About ${keyword}`, delay_seconds: 30, max_age_minutes: 60, daily_cap: 50, per_post_cap: 20,
  cooldown_minutes: cooldown, first_reply_only: false, comment_action: 'reply', escalate_keywords: [], priority: 0,
});
const rules = vi.hoisted(() => ({ list: [] as any[] }));

vi.mock('./db', () => ({
  readSecret: async () => null,
  deferJob: async () => undefined,
  callRpc: async (fn: string) => (fn === 'workspace_plan' ? 'solo' : null),
  rest: async (path: string, init?: { method?: string; body?: string }) => {
    const url = new URL(path, 'http://db');
    if (url.pathname.endsWith('/comments')) {
      if (!url.searchParams.has('id')) return [];
      const id = url.searchParams.get('id')!.slice(3);
      return [{ id, workspace_id: 'ws', channel_id: 'ch', platform: 'threads', external_id: `x${id}`, external_post_id: 'p', parent_external_id: null,
        author_name: '@ana', author_external_id: state.author, body: state.body, created_at: new Date().toISOString(), is_own: false, status: 'new', kind: 'comment' }];
    }
    if (url.pathname.endsWith('/connected_channels')) return [{ status: 'connected' }];
    if (url.pathname.endsWith('/auto_reply_rules')) return rules.list;
    if (!url.pathname.endsWith('/auto_reply_events')) return [];
    if (init?.method === 'POST') {
      const row = { ...JSON.parse(init.body!)[0], id: `e${state.events.length}`, job_id: null, created_at: new Date().toISOString() };
      state.events.push(row);
      return [row];
    }
    return state.events.filter((e) =>
      [...url.searchParams].every(([k, v]) => {
        if (v.startsWith('eq.')) return String(e[k]) === v.slice(3);
        if (v.startsWith('neq.')) return String(e[k]) !== v.slice(4);
        if (v.startsWith('gte.')) return e[k] >= v.slice(4);
        if (v.startsWith('in.(')) return v.slice(4, -1).split(',').includes(e[k]);
        return true;
      })).slice(Number(url.searchParams.get('offset') ?? 0));
  },
}));
vi.mock('./rest', () => ({
  restPatch: async (_t: string, id: string, patch: object) => { Object.assign(state.events.find((e) => e.id === id)!, patch); },
}));

import { handleAutoReply } from './autoReply';

let n = 0;
async function comment(body: string) {
  state.body = body;
  await handleAutoReply({ id: ++n, kind: 'auto_reply', payload: { target_kind: 'comment', target_id: `c${n}` }, status: 'running', run_at: '', attempts: 1, max_attempts: 5 } as any);
  const e = state.events[state.events.length - 1];
  return { rule: e.rule_id, status: e.status, reason: e.reason };
}

describe('cooldown', () => {
  beforeEach(() => {
    state.events = [];
    state.author = 'ana';
    rules.list = [rule('berminat', 'berminat'), rule('dm', 'dm')];
  });

  it('lets another rule answer the same person', async () => {
    expect(await comment('berminat')).toMatchObject({ rule: 'berminat', status: 'queued' });
    expect(await comment('dm please')).toMatchObject({ rule: 'dm', status: 'queued' });
  });

  it('still holds the same rule back for the same person, not for others', async () => {
    await comment('berminat');
    const again = await comment('berminat lagi');
    expect(again.status).toBe('skipped');
    expect(again.reason).toContain('cooldown 1440 min');
    state.author = 'ben';
    expect((await comment('berminat')).status).toBe('queued');
  });

  it('answers every time when the cooldown is 0', async () => {
    rules.list = [rule('berminat', 'berminat', 0)];
    await comment('berminat');
    expect((await comment('berminat')).status).toBe('queued');
  });
});

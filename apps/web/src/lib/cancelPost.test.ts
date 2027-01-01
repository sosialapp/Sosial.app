import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { cancelScheduled, goingOut, takeOffSchedule } from './cancelPost';
import { cancelPostMessages } from './i18n/cancelPost';

type Row = Record<string, unknown>;

/** Two tables in memory; `log` keeps the order of the writes. */
function db(targets: Row[], failOn = '') {
  const tables: Record<string, Row[]> = {
    posts: [{ id: 'p1', status: 'queued', scheduled_at: '2030-01-01T00:00:00Z' }],
    post_targets: targets.map((t, i) => ({ id: `t${i}`, post_id: 'p1', scheduled_at: '2030-01-01T00:00:00Z', sent_at: null, ...t })),
  };
  const log: string[] = [];
  const sb = {
    from(table: string) {
      let rows = tables[table];
      let patch: Row | null = null;
      const q = {
        select: () => q,
        update: (p: Row) => { patch = p; return q; },
        eq: (k: string, v: unknown) => { rows = rows.filter((r) => r[k] === v); return q; },
        in: (k: string, v: unknown[]) => { rows = rows.filter((r) => v.includes(r[k])); return q; },
        then: (ok: (v: unknown) => unknown) => {
          if (patch) {
            log.push(table);
            if (failOn === table) return Promise.resolve({ data: null, error: { message: 'down' } }).then(ok);
            rows.forEach((r) => Object.assign(r, patch));
          }
          return Promise.resolve({ data: rows.map((r) => ({ ...r })), error: null }).then(ok);
        },
      };
      return q;
    },
  } as unknown as SupabaseClient;
  return { sb, post: tables.posts[0], targets: tables.post_targets, log };
}

describe('cancel a scheduled post', () => {
  it('goes back to a draft with no time, channels first', async () => {
    const d = db([{ status: 'queued' }, { status: 'ready' }, { status: 'needs_approval' }]);
    expect(await takeOffSchedule(d.sb, 'p1')).toEqual({ status: 'draft', targetIds: ['t0', 't1', 't2'] });
    expect(d.post).toMatchObject({ status: 'draft', scheduled_at: null });
    expect(d.targets.every((t) => t.status === 'pending' && t.scheduled_at === null)).toBe(true);
    expect(d.log).toEqual(['post_targets', 'posts']);
  });

  it('never calls a post that is partly live a draft', async () => {
    const d = db([{ status: 'sent', sent_at: '2026-12-30T01:00:00Z' }, { status: 'queued' }]);
    expect(await takeOffSchedule(d.sb, 'p1')).toMatchObject({ status: 'sent', targetIds: ['t1'] });
    expect(d.post).toMatchObject({ status: 'sent', sent_at: '2026-12-30T01:00:00Z' });
    expect(d.targets.map((t) => t.status)).toEqual(['sent', 'skipped']);
    const f = db([{ status: 'sent', sent_at: null }, { status: 'failed' }, { status: 'queued' }]);
    expect(await takeOffSchedule(f.sb, 'p1')).toMatchObject({ status: 'partial' });
  });

  it('does not touch a post on its way out, and says so when a write fails', async () => {
    const d = db([{ status: 'publishing' }, { status: 'queued' }]);
    await expect(takeOffSchedule(d.sb, 'p1')).rejects.toThrow('publishing');
    expect(d.log).toEqual([]);
    const f = db([{ status: 'queued' }], 'post_targets');
    await expect(takeOffSchedule(f.sb, 'p1')).rejects.toThrow('down');
    expect(f.post.status).toBe('queued');
  });

  it('waits when the time has just come, not when the post is early or stuck', async () => {
    const now = Date.parse('2027-01-02T09:15:30Z');
    const at = (iso: string) => goingOut([{ status: 'queued', scheduled_at: iso }], now);
    expect([at('2027-01-02T09:15:00Z'), at('2027-01-02T09:16:00Z'), at('2027-01-02T08:00:00Z')]).toEqual([true, false, false]);
    const d = db([{ status: 'queued', scheduled_at: new Date().toISOString() }]);
    await expect(cancelScheduled(d.sb, ['p1'])).rejects.toThrow();
    expect(d.log).toEqual([]);
  });

  it('has every text in every language', () => {
    const keys = Object.keys(cancelPostMessages.en);
    for (const [locale, texts] of Object.entries(cancelPostMessages)) {
      expect(keys.filter((k) => !texts[k]), locale).toEqual([]);
      expect(JSON.stringify(texts), locale).not.toContain('\u2014');
    }
  });
});

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ZAP_LIMITS, X_COST_MICROS, xPostsLeft, xTopupMicros, zapIncluded } from './limits';
import { PLAN_ORDER } from '@/lib/billing/plans';

const sql = readFileSync(
  fileURLToPath(new URL('../../../../../supabase/migrations/20261215010000_p264_zap_foundation.sql', import.meta.url)),
  'utf8',
);

/** The plan_limits row p264 writes for one plan. */
function sqlRow(plan: string): Record<string, number | null> {
  const line = sql.split('\n').find((l) => l.startsWith('update public.plan_limits set zap_posts') && l.includes(`where plan = '${plan}'`));
  if (!line) throw new Error(`no p264 row for ${plan}`);
  const out: Record<string, number | null> = {};
  for (const m of line.matchAll(/(\w+) = (null|\d+)/g)) out[m[1]] = m[2] === 'null' ? null : Number(m[2]);
  return out;
}

describe('Zap limits', () => {
  it('match plan_limits in migration p264 for every plan', () => {
    for (const plan of [...PLAN_ORDER, 'ultimate'] as const) {
      const row = sqlRow(plan);
      const l = ZAP_LIMITS[plan];
      expect([row.zap_posts, row.zap_replies, row.zap_conversations, row.zap_dms, row.x_credit_micros], plan)
        .toEqual([l.posts, l.replies, l.conversations, l.dms, l.xCreditMicros]);
    }
  });

  it('is Ultimate only (p302)', () => {
    expect(zapIncluded('free')).toBe(false);
    expect(zapIncluded('solo')).toBe(false);
    expect(zapIncluded('team')).toBe(false);
    expect(zapIncluded('team', ['team', 'ultimate'])).toBe(true);
    expect(zapIncluded('free', ['solo', 'team', 'business', 'ultimate'])).toBe(false);
    expect(zapIncluded('business')).toBe(false);
    expect(zapIncluded('ultimate')).toBe(true);
    const sql302 = readFileSync(
      fileURLToPath(new URL('../../../../../supabase/migrations/20261218220000_p302_zap_ultimate_only.sql', import.meta.url)),
      'utf8',
    );
    expect(sql302).toMatch(/owner_plan\(.*\) = 'ultimate'/);
  });

  it('keeps the unused lower-plan allowances in order', () => {
    const order = ['solo', 'team', 'business'] as const;
    for (let i = 1; i < order.length; i++) {
      const a = ZAP_LIMITS[order[i - 1]];
      const b = ZAP_LIMITS[order[i]];
      expect(b.posts!).toBeGreaterThan(a.posts!);
      expect(b.replies!).toBeGreaterThan(a.replies!);
      expect(b.xCreditMicros!).toBeGreaterThan(a.xCreditMicros!);
    }
  });

  it('shows X credit as plain posts left: Solo $3 is 200 posts', () => {
    expect(xPostsLeft(ZAP_LIMITS.solo.xCreditMicros)).toBe(200);
    expect(xPostsLeft(14_999)).toBe(0);
    expect(xPostsLeft(-5)).toBe(0);
    expect(xPostsLeft(null)).toBeNull();
    // A link post costs about 13 plain posts.
    expect(Math.round(X_COST_MICROS.linkPost / X_COST_MICROS.post)).toBe(13);
  });

  it('prices top-ups at about 1.4x cost with a $5 minimum', () => {
    expect(xTopupMicros(4.99)).toBe(0);
    expect(xTopupMicros(Number.NaN)).toBe(0);
    expect(xTopupMicros(5)).toBe(3_571_428);
    expect(xPostsLeft(xTopupMicros(5))).toBe(238);
  });

  it('keeps Zap behind the beta list and the charges service-only', () => {
    expect(sql).toMatch(/zap_consume[\s\S]*?not exists \(select 1 from public\.zap_access/);
    expect(sql).toContain('revoke all on function public.zap_consume(uuid, text, text) from public, anon, authenticated;');
    expect(sql).toContain('revoke all on function public.x_credit_consume(uuid, bigint, text, text) from public, anon, authenticated;');
    expect(sql).toMatch(/admin_set_zap_access[\s\S]*?if not public\.is_app_admin\(\)/);
    // Spends never take the balance below zero.
    expect(sql).toContain('if v_inc_left + v_top_left < p_micros then');
  });
});

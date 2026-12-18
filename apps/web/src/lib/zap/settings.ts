/**
 * Zap setup (docs/zap-plan.md, Phase 4): what the owner tells Zap, checked
 * before it is saved to zap_settings. Pure, so the web route and its tests
 * share it. The worker and zap-agent read the same shapes:
 *
 *   role        about, business_type, sells, faq [{q, a}], tone, timezone
 *               (zap-agent describes every key; prices and links in the FAQ
 *               count as known facts for the reply check)
 *   goals       main, posts_per_week (worker zapSkills.postsPerWeek: 0..7),
 *               report_email (weekly report email, p303; default on)
 *   guardrails  banned_words, max_per_person_daily (1..10), auto_daily (0..500)
 *   autonomy    { conversations | posting: { "*" | channel id: level } }
 */

export type ZapLevel = 'off' | 'approve' | 'auto';
export type ZapSkillKey = 'conversations' | 'posting';
export const ZAP_SKILLS: readonly ZapSkillKey[] = ['conversations', 'posting'];

export const BUSINESS_SUGGESTIONS = [
  'Online shop', 'Restaurant or cafe', 'Beauty salon', 'School or tuition centre', 'Clinic', 'Gym or studio',
  'Agency', 'Creator', 'Real estate', 'Software', 'Nonprofit', 'Local service',
] as const;

export const GOALS = ['sales', 'bookings', 'followers', 'clicks', 'support'] as const;
export type ZapGoal = (typeof GOALS)[number];
export const GOAL_LABELS: Record<ZapGoal, string> = {
  sales: 'More sales',
  bookings: 'More bookings',
  followers: 'More followers',
  clicks: 'More link clicks',
  support: 'Happy customers',
};

export const FAQ_MAX = 20;
export const BANNED_MAX = 100;

export interface ZapFaq {
  q: string;
  a: string;
}

export interface ZapSetup {
  enabled: boolean;
  role: {
    business_type: string;
    about: string;
    sells: boolean;
    tone: string;
    timezone: string;
    faq: ZapFaq[];
  };
  goals: { main: ZapGoal; posts_per_week: number; report_email: boolean };
  guardrails: { banned_words: string[]; max_per_person_daily: number; auto_daily: number };
  autonomy: Record<ZapSkillKey, Record<string, ZapLevel>>;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\r\n/g, '\n').trim().slice(0, max) : '');
const int = (v: unknown, lo: number, hi: number, dflt: number) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.floor(n))) : dflt;
};

/** Stored levels: 'suggest' (Phases 2 and 3) reads as approve. */
export function levelOf(v: unknown): ZapLevel | null {
  if (v === 'off') return 'off';
  if (v === 'auto') return 'auto';
  if (v === 'approve' || v === 'suggest') return 'approve';
  return null;
}

export function validTimezone(tz: string): boolean {
  if (!tz) return false;
  try {
    Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** What the page shows for a zap_settings row (or none yet). */
export function setupFromRow(row: { enabled?: unknown; role?: unknown; goals?: unknown; guardrails?: unknown; autonomy?: unknown } | null): ZapSetup {
  const role = obj(row?.role);
  const goals = obj(row?.goals);
  const guard = obj(row?.guardrails);
  const autonomy = obj(row?.autonomy);
  const main = GOALS.includes(goals.main as ZapGoal) ? (goals.main as ZapGoal) : 'sales';
  const levels = (skill: ZapSkillKey): Record<string, ZapLevel> => {
    const raw = autonomy[skill];
    if (typeof raw === 'string') return { '*': levelOf(raw) ?? 'off' };
    const out: Record<string, ZapLevel> = { '*': 'approve' };
    for (const [k, v] of Object.entries(obj(raw))) {
      const l = levelOf(v);
      if (l) out[k] = l;
    }
    return out;
  };
  return {
    enabled: row?.enabled === true,
    role: {
      business_type: str(role.business_type, 100),
      about: text(role.about, 1500),
      sells: role.sells !== false,
      tone: str(role.tone, 300),
      timezone: validTimezone(str(role.timezone, 64)) ? str(role.timezone, 64) : '',
      faq: (Array.isArray(role.faq) ? role.faq : [])
        .map((f) => ({ q: str(obj(f).q, 200), a: text(obj(f).a, 500) }))
        .filter((f) => f.q && f.a)
        .slice(0, FAQ_MAX),
    },
    goals: { main, posts_per_week: int(goals.posts_per_week, 0, 7, 5), report_email: goals.report_email !== false },
    guardrails: {
      banned_words: (Array.isArray(guard.banned_words) ? guard.banned_words : [])
        .map((w) => str(w, 60))
        .filter(Boolean)
        .slice(0, BANNED_MAX),
      max_per_person_daily: int(guard.max_per_person_daily, 1, 10, 10),
      auto_daily: int(guard.auto_daily, 0, 500, 30),
    },
    autonomy: { conversations: levels('conversations'), posting: levels('posting') },
  };
}

/**
 * Check what the page sent. Unknown keys are dropped, sizes are capped, and
 * autonomy may only name this workspace's channels (or "*").
 */
export function readSetup(raw: unknown, channelIds: ReadonlySet<string>): { ok: true; value: ZapSetup } | { ok: false; error: string } {
  const b = obj(raw);
  const role = obj(b.role);
  const goals = obj(b.goals);
  const guard = obj(b.guardrails);
  const autonomy = obj(b.autonomy);

  const tz = str(role.timezone, 64);
  if (tz && !validTimezone(tz)) return { ok: false, error: `Unknown timezone "${tz}".` };
  const about = text(role.about, 3000);
  if (about.length > 1500) return { ok: false, error: 'Keep "about your business" under 1,500 characters.' };

  const faqIn = Array.isArray(role.faq) ? role.faq : [];
  if (faqIn.length > FAQ_MAX) return { ok: false, error: `Up to ${FAQ_MAX} questions.` };
  const faq: ZapFaq[] = [];
  for (const f of faqIn) {
    const q = str(obj(f).q, 400);
    const a = text(obj(f).a, 1000);
    if (!q && !a) continue;
    if (!q || !a) return { ok: false, error: 'Each question needs an answer (or remove it).' };
    if (q.length > 200 || a.length > 500) return { ok: false, error: 'Keep questions under 200 and answers under 500 characters.' };
    faq.push({ q, a });
  }

  const goal = goals.main === undefined ? 'sales' : goals.main;
  if (!GOALS.includes(goal as ZapGoal)) return { ok: false, error: 'Pick a goal from the list.' };

  const banned = Array.isArray(guard.banned_words)
    ? guard.banned_words
    : typeof guard.banned_words === 'string'
      ? guard.banned_words.split(/[,\n]/)
      : [];
  const words = [...new Set(banned.map((w) => str(w, 61)).filter(Boolean))];
  if (words.length > BANNED_MAX) return { ok: false, error: `Up to ${BANNED_MAX} words or phrases.` };
  if (words.some((w) => w.length > 60)) return { ok: false, error: 'Keep each word or phrase under 60 characters.' };

  const levels: Record<ZapSkillKey, Record<string, ZapLevel>> = { conversations: {}, posting: {} };
  for (const skill of ZAP_SKILLS) {
    const map = obj(autonomy[skill]);
    for (const [k, v] of Object.entries(map)) {
      if (k !== '*' && !channelIds.has(k)) continue; // a channel that left the workspace
      const l = levelOf(v);
      if (!l) return { ok: false, error: 'Pick Off, Ask me or Autopilot for each channel.' };
      levels[skill][k] = l;
    }
    if (!levels[skill]['*']) levels[skill]['*'] = 'approve';
  }

  return {
    ok: true,
    value: {
      enabled: b.enabled === true,
      role: {
        business_type: str(role.business_type, 100),
        about,
        sells: role.sells !== false,
        tone: str(role.tone, 300),
        timezone: tz,
        faq,
      },
      goals: { main: goal as ZapGoal, posts_per_week: int(goals.posts_per_week, 0, 7, 5), report_email: goals.report_email !== false },
      guardrails: {
        banned_words: words,
        max_per_person_daily: int(guard.max_per_person_daily, 1, 10, 10),
        auto_daily: int(guard.auto_daily, 0, 500, 30),
      },
      autonomy: levels,
    },
  };
}

/** The zap_settings columns for a checked setup. An empty timezone is left
 *  out, so Zap keeps using the zone the account's posts were planned in. */
export function setupToRow(s: ZapSetup): { enabled: boolean; role: Record<string, unknown>; goals: Record<string, unknown>; guardrails: Record<string, unknown>; autonomy: Record<string, unknown> } {
  const { timezone, ...role } = s.role;
  return {
    enabled: s.enabled,
    role: timezone ? { ...role, timezone } : role,
    goals: { ...s.goals },
    guardrails: { ...s.guardrails },
    autonomy: { conversations: { ...s.autonomy.conversations }, posting: { ...s.autonomy.posting } },
  };
}

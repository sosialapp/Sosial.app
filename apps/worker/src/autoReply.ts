/**
 * Keyword auto-replies for comments and DMs (p115).
 *
 * The DB triggers only enqueue one `auto_reply` job per new inbound row. This
 * module decides whether a rule matches, applies the guardrails, and then
 * hands the actual send back to the existing `reply_comment` / `send_message`
 * jobs, so every provider adapter, token refresh and retry path stays in one
 * place.
 *
 * The matcher and template renderer are pure and unit-tested (autoReply.test).
 * Everything here is deterministic: no AI, no network call when a rule cannot
 * match.
 */
import type { Job } from './db';
import { rest, callRpc } from './db';
import { restPatch } from './rest';
import { debug, info, warn } from './logger';
import { handleUnmatched } from './zap';
import { xInboxEnabled } from './xInbox';

export type TargetKind = 'comment' | 'message';
export type MatchMode = 'word' | 'contains' | 'exact';
export type KeywordMode = 'any' | 'all';

export interface AutoReplySettings {
  workspace_id: string;
  paused: boolean;
  dry_run: boolean;
}

export interface AutoReplyRule {
  id: string;
  workspace_id: string;
  name: string;
  enabled: boolean;
  dry_run: boolean;
  /** 'both': one rule answers comments and messages (p162). */
  scope: 'comments' | 'messages' | 'both';
  channel_id: string | null;
  match_mode: MatchMode;
  keywords: string[];
  keyword_mode: KeywordMode;
  reply_text: string;
  delay_seconds: number;
  max_age_minutes: number;
  daily_cap: number;
  per_post_cap: number;
  cooldown_minutes: number;
  first_reply_only: boolean;
  /** p251: reply | dm | both (comments only; older rows read as reply). */
  comment_action?: 'reply' | 'dm' | 'both' | null;
  /** p261: the DM to the commenter for 'both' (null: reply_text). */
  dm_text?: string | null;
  /** p261: wait before that DM (null: delay_seconds). */
  dm_delay_seconds?: number | null;
  /** p262: up to 4 extra responses; one of reply_text + these is picked. */
  reply_variants?: string[] | null;
  /** p263: up to 4 extra DM responses; one of dm_text + these is picked. */
  dm_variants?: string[] | null;
  /** p347: answer comments on these posts only (network post ids; empty or missing: every post). */
  only_posts?: string[] | null;
  escalate_keywords: string[];
  priority: number;
}

interface EventRow {
  id: string;
  workspace_id: string;
  rule_id: string | null;
  channel_id: string;
  target_kind: TargetKind;
  target_id: string;
  conversation_id: string | null;
  external_post_id: string | null;
  external_id: string | null;
  author_key: string | null;
  target_preview: string | null;
  status: 'queued' | 'sent' | 'skipped' | 'failed' | 'canceled';
  reason: string | null;
  reply_text: string | null;
  job_id: number | null;
  created_at: string;
  sent_at?: string | null;
}

/** Comment replies exist on these providers (see reply-comment edge fn). */
const COMMENT_PROVIDERS = new Set([
  'facebook', 'instagram', 'threads', 'mastodon', 'bluesky', 'youtube', 'linkedin',
  // p249. DEV is read only (no comment write API), so it is not here.
  'telegram', 'vk', 'wordpress', 'hashnode', 'gmb',
  // p293: TikTok API for Business Accounts comments.
  'tiktok_business',
]);

/** DM sends exist on these providers (Threads/YouTube have no DM surface). */
// No 'tiktok_business' until TikTok approves messaging access: no DM reaches us,
// so a rule for them would never run. Add it here (web, app, worker) once it does.
const MESSAGE_PROVIDERS = new Set([
  'facebook', 'instagram', 'mastodon', 'bluesky', 'telegram', 'vk',
]);

/**
 * Per-provider reply length. Comment limits deliberately mirror the platform
 * comment caps, not the post caps (X is the one that bites people). Mastodon
 * defaults to 500 because the instance limit is unknown at this layer.
 */
const REPLY_LIMITS: Record<string, { comment: number; message: number }> = {
  facebook: { comment: 8000, message: 2000 },
  instagram: { comment: 2200, message: 1000 },
  threads: { comment: 500, message: 500 },
  x: { comment: 280, message: 10000 },
  bluesky: { comment: 300, message: 1000 },
  mastodon: { comment: 500, message: 500 },
  youtube: { comment: 10000, message: 10000 },
  linkedin: { comment: 1250, message: 1250 },
  telegram: { comment: 4096, message: 4096 },
  vk: { comment: 4096, message: 4096 },
  wordpress: { comment: 5000, message: 5000 },
  hashnode: { comment: 5000, message: 5000 },
  gmb: { comment: 4096, message: 4096 },
  tiktok_business: { comment: 2000, message: 6000 },
};

const PLATFORM_LABELS: Record<string, string> = {
  facebook: 'Facebook',
  instagram: 'Instagram',
  threads: 'Threads',
  x: 'X',
  bluesky: 'Bluesky',
  mastodon: 'Mastodon',
  youtube: 'YouTube',
  linkedin: 'LinkedIn',
  telegram: 'Telegram',
  vk: 'VK',
  wordpress: 'WordPress',
  hashnode: 'Hashnode',
  gmb: 'Google Business',
  tiktok_business: 'TikTok',
};

/* ------------------------------ pure matcher ------------------------------ */

/** Lower-case, collapse whitespace and trim. Inputs are never mutated. */
export function normalizeMatchText(input: string | null | undefined): string {
  return String(input ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * True when `keyword` appears in `body` under the chosen mode.
 *
 * - word (default): whole word/phrase, so "price" matches "what's the price?"
 *   but not "pricing" or "priced". Unicode letters and digits count as word
 *   characters, punctuation and emoji are boundaries.
 * - contains: raw substring, for people who really want partial matches.
 * - exact: the whole message equals the keyword (ignoring case/whitespace).
 */
export function matchesKeyword(
  body: string | null | undefined,
  keyword: string | null | undefined,
  mode: MatchMode = 'word',
): boolean {
  const haystack = normalizeMatchText(body);
  const needle = normalizeMatchText(keyword);
  if (!haystack || !needle) return false;

  if (mode === 'contains') return haystack.includes(needle);
  if (mode === 'exact') return haystack === needle;

  const re = new RegExp(
    `(^|[^\\p{L}\\p{N}_])${escapeRegExp(needle)}($|[^\\p{L}\\p{N}_])`,
    'u',
  );
  return re.test(haystack);
}

/** Any/all keywords, each tested with the same mode. Empty lists never match. */
export function matchesKeywords(
  body: string | null | undefined,
  keywords: string[] | null | undefined,
  mode: MatchMode = 'word',
  keywordMode: KeywordMode = 'any',
): boolean {
  const list = (keywords ?? []).map((k) => normalizeMatchText(k)).filter(Boolean);
  if (!list.length) return false;
  if (keywordMode === 'all') {
    return list.every((k) => matchesKeyword(body, k, mode));
  }
  return list.some((k) => matchesKeyword(body, k, mode));
}

export interface TemplateVars {
  name?: string | null;
  handle?: string | null;
  platform?: string | null;
  body?: string | null;
}

/**
 * Replace {{name}}, {{first_name}}, {{handle}}, {{platform}} and {{text}}.
 * Unknown placeholders become an empty string instead of leaking "{{foo}}"
 * into a public reply. Line breaks and emoji in the template are preserved.
 */
export function renderTemplate(template: string, vars: TemplateVars): string {
  const name = String(vars.name ?? '').trim();
  const handle = String(vars.handle ?? '').trim() || name;
  const values: Record<string, string> = {
    name,
    first_name: name.split(/\s+/)[0] ?? '',
    handle,
    username: handle,
    platform: PLATFORM_LABELS[String(vars.platform ?? '')] ?? String(vars.platform ?? ''),
    text: String(vars.body ?? '').trim(),
  };
  return template
    .replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (_m, key: string) => values[key.toLowerCase()] ?? '')
    .trim();
}

/** Providers where Sosial can DM the author of a comment (p251). Mirrors
 *  the adapters' messageCommenter and request_private_reply in SQL. */
const DM_COMMENTER_PROVIDERS = new Set(['facebook', 'instagram', 'bluesky', 'mastodon', 'telegram', 'vk']);

export function providerCanDmCommenter(provider: string): boolean {
  if (provider === 'x') return xInboxEnabled();
  return DM_COMMENTER_PROVIDERS.has(provider);
}

export function commentActionOf(rule: { comment_action?: string | null }): 'reply' | 'dm' | 'both' {
  return rule.comment_action === 'dm' || rule.comment_action === 'both' ? rule.comment_action : 'reply';
}

const GENERIC_AUTHOR_NAMES = new Set([
  'instagram user',
  'threads user',
  'page visitor',
  'facebook user',
  'x user',
  'tiktok user',
  'unknown',
]);

export function isGenericAuthorName(name: string | null | undefined): boolean {
  const n = normalizeMatchText(name);
  return !n || GENERIC_AUTHOR_NAMES.has(n);
}

/**
 * Stable per-person cooldown key. Prefer the platform author id; fall back to
 * the handle, but never collapse anonymous/placeholder names like
 * "Instagram user" across every commenter.
 */
export function commentAuthorKey(input: {
  id: string;
  platform?: string | null;
  authorName?: string | null;
  authorExternalId?: string | null;
}): string {
  const ext = String(input.authorExternalId ?? '').trim();
  if (ext) return `ext:${String(input.platform ?? '').toLowerCase()}:${ext}`;
  if (isGenericAuthorName(input.authorName)) return `comment:${input.id}`;
  return `name:${normalizeMatchText(input.authorName)}`;
}

/** Every response a rule may send (p262): reply_text first, then its extras. */
export function responsesOf(rule: Pick<AutoReplyRule, 'reply_text' | 'reply_variants'>): string[] {
  const all = [rule.reply_text, ...(Array.isArray(rule.reply_variants) ? rule.reply_variants : [])]
    .map((t) => String(t ?? '').trim())
    .filter(Boolean);
  return [...new Set(all)].slice(0, 5);
}

/**
 * Pick one response at random, fairly: the ones this rule used least among
 * its recent sends go first, so over a few replies every response gets its
 * turn and the same text never repeats back to back. `recent` is the newest
 * first list of texts the rule sent, already rendered or raw.
 */
export function pickResponse(responses: string[], recent: string[], rand: () => number = Math.random): string {
  if (responses.length <= 1) return responses[0] ?? '';
  // A sent text came from a response when that response's fixed words appear
  // in it as whole words ({{name}} and friends vary per person).
  const usedIn = (r: string, sent: string) => {
    const core = templateCore(r);
    return !!core && ` ${bare(sent)} `.includes(` ${core} `);
  };
  const uses = responses.map((r) => recent.filter((t) => usedIn(r, t)).length);
  const min = Math.min(...uses);
  let pool = responses.filter((_, i) => uses[i] === min);
  // Never the same as the very last one when there is another choice.
  const last = recent[0];
  if (last && pool.length > 1) {
    const notLast = pool.filter((r) => !usedIn(r, last));
    if (notLast.length) pool = notLast;
  }
  return pool[Math.floor(rand() * pool.length) % pool.length];
}

async function recentRuleReplies(ruleId: string, n: number): Promise<string[]> {
  try {
    const rows = await rest<{ reply_text: string | null }[]>(
      `/rest/v1/auto_reply_events?rule_id=eq.${q(ruleId)}&reply_text=not.is.null` +
        `&status=in.(queued,sent)&select=reply_text&order=created_at.desc&limit=${n}`,
    );
    return (rows ?? []).map((r) => String(r.reply_text ?? '')).filter(Boolean);
  } catch {
    return [];
  }
}

/** Text of the private message for a 'both' rule: its own DM text, else the reply. */
export function dmTextOf(rule: Pick<AutoReplyRule, 'reply_text' | 'dm_text'>): string {
  const own = String(rule.dm_text ?? '').trim();
  return own || String(rule.reply_text ?? '').trim();
}

/** Every DM response for a 'both' rule (p263): dm_text first, then its extras. */
export function dmResponsesOf(rule: Pick<AutoReplyRule, 'reply_text' | 'dm_text' | 'dm_variants'>): string[] {
  const all = [dmTextOf(rule), ...(Array.isArray(rule.dm_variants) ? rule.dm_variants : [])]
    .map((t) => String(t ?? '').trim())
    .filter(Boolean);
  return [...new Set(all)].slice(0, 5);
}

/** Provider can receive the send at all. */
export function providerCanReply(kind: TargetKind, provider: string): boolean {
  // X replies and DMs only with the X inbox switch on (self-hosted installs).
  if (provider === 'x') return xInboxEnabled();
  return kind === 'comment' ? COMMENT_PROVIDERS.has(provider) : MESSAGE_PROVIDERS.has(provider);
}

/** Max characters the platform accepts for this reply. */
export function replyLimit(kind: TargetKind, provider: string): number {
  return REPLY_LIMITS[provider]?.[kind] ?? 2000;
}

/* ------------------------------- DB helpers ------------------------------- */

function q(value: string): string {
  return encodeURIComponent(value);
}

function isoSince(minutes: number): string {
  return new Date(Date.now() - Math.max(0, minutes) * 60_000).toISOString();
}

export async function loadSettings(workspaceId: string): Promise<AutoReplySettings> {
  const rows = await rest<AutoReplySettings[]>(
    `/rest/v1/auto_reply_settings?workspace_id=eq.${q(workspaceId)}&select=workspace_id,paused,dry_run`,
  );
  return rows?.[0] ?? { workspace_id: workspaceId, paused: false, dry_run: false };
}

async function loadRules(workspaceId: string, scope: 'comments' | 'messages'): Promise<AutoReplyRule[]> {
  const rows = await rest<AutoReplyRule[]>(
    `/rest/v1/auto_reply_rules?workspace_id=eq.${q(workspaceId)}` +
      `&scope=in.(${scope},both)&enabled=eq.true` +
      `&select=*&order=priority.desc,created_at.asc`,
  );
  return Array.isArray(rows) ? rows : [];
}

/** Does a live comment rule cover this channel? Mirrors the sync cron (p325). */
export async function hasCommentRule(workspaceId: string, channelId: string): Promise<boolean> {
  const rules = await rest<{ id: string }[]>(
    `/rest/v1/auto_reply_rules?workspace_id=eq.${q(workspaceId)}&enabled=eq.true&scope=in.(comments,both)` +
      `&or=(channel_id.is.null,channel_id.eq.${q(channelId)})&select=id&limit=1`,
  );
  return !!rules?.length && !(await loadSettings(workspaceId)).paused;
}

async function loadRule(ruleId: string): Promise<AutoReplyRule | null> {
  const rows = await rest<AutoReplyRule[]>(
    `/rest/v1/auto_reply_rules?id=eq.${q(ruleId)}&select=*`,
  );
  return rows?.[0] ?? null;
}

async function loadEvent(eventId: string): Promise<EventRow | null> {
  const rows = await rest<EventRow[]>(
    `/rest/v1/auto_reply_events?id=eq.${q(eventId)}&select=*`,
  );
  return rows?.[0] ?? null;
}

async function insertEvent(body: Record<string, unknown>): Promise<EventRow | null> {
  const rows = await rest<EventRow[]>(
    '/rest/v1/auto_reply_events?on_conflict=target_kind,target_id',
    {
      method: 'POST',
      headers: { Prefer: 'return=representation,resolution=ignore-duplicates' },
      body: JSON.stringify([body]),
    },
  );
  return rows?.[0] ?? null;
}

async function finish(eventId: string, status: EventRow['status'], reason: string | null): Promise<void> {
  await restPatch('auto_reply_events', eventId, { status, reason });
}

/** Up to `cap` matching event ids. The event being evaluated is excluded. */
/** `cap` when that many matching replies exist, else 0. Asks for the cap-th row
 *  only: the API returns 1,000 rows at most, so counting rows never got further. */
export async function eventCount(eventId: string, filters: string, cap: number): Promise<number> {
  const nth = Math.max(1, cap);
  const rows = await rest<{ id: string }[]>(
    `/rest/v1/auto_reply_events?${filters}` +
      `&id=neq.${q(eventId)}&status=in.(queued,sent)&select=id&offset=${nth - 1}&limit=1`,
  );
  return rows?.length ? nth : 0;
}

/* -------------------------------- guardrails ------------------------------- */


/** Letters and digits only, single spaces: punctuation and emoji never decide a match. */
function bare(text: string): string {
  return normalizeMatchText(text).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** The longest fixed phrase of a reply template (between {{placeholders}}), bare. */
export function templateCore(template: string): string {
  return template
    .split(/\{\{\s*[a-z_]+\s*\}\}/gi)
    .map(bare)
    .sort((a, b) => b.length - a.length)[0] ?? '';
}

/**
 * Bot-loop guard: does this incoming text look like one of OUR auto-replies?
 * Two auto-responders (ours and another page's) would otherwise answer each
 * other forever. True when the text contains the first 40 characters of any
 * enabled rule's longest fixed phrase (needs at least 12 to be meaningful).
 */
export function looksLikeOurReply(text: string, templates: string[]): boolean {
  const body = bare(text);
  if (!body) return false;
  return templates.some((t) => {
    const core = templateCore(t).slice(0, 40).trim();
    return core.length >= 12 && body.includes(core);
  });
}

/* ------------------------------ plan limits ------------------------------- */

/**
 * Plan envelope for auto-replies. Keep in sync with AUTO_REPLY_LIMITS in
 * apps/web/src/lib/autoReply.ts and src/utils/autoReply.ts.
 *
 * - free:     first FREE_RULE_LIMIT rules, at least 30 seconds before a reply,
 *             100 replies a day and 60 an hour for the whole team;
 * - solo:     every rule, at least 10 seconds, 1,000 a day and 500 an hour;
 * - team:     the same, 5,000 a day and 500 an hour for the whole team;
 * - business: the same, 15,000 a day and 1,500 an hour for the whole team;
 * - ultimate: every rule, at least 10 seconds, no team-wide caps.
 *
 * The 10 second floor applies to every plan: an instant reply looks like a
 * bot to the platforms and leaves no time for a teammate to step in. Per-rule
 * caps, per-post caps, cooldowns and the loop guard still apply on Ultimate.
 */
export const MIN_DELAY_SECONDS = 10;
export const FREE_MIN_DELAY_SECONDS = 30;
export const FREE_RULE_LIMIT = 2;

export type ReplyTier = 'free' | 'solo' | 'team' | 'business' | 'ultimate';

export interface TierLimits {
  minDelaySeconds: number;
  /** Team-wide replies per rolling 24 h; null = unlimited. */
  dailyCap: number | null;
  /** Team-wide replies per rolling hour; null = unlimited. */
  hourlyCap: number | null;
}

export const TIER_LIMITS: Record<ReplyTier, TierLimits> = {
  free: { minDelaySeconds: FREE_MIN_DELAY_SECONDS, dailyCap: 100, hourlyCap: 60 },
  solo: { minDelaySeconds: MIN_DELAY_SECONDS, dailyCap: 1000, hourlyCap: 500 },
  team: { minDelaySeconds: MIN_DELAY_SECONDS, dailyCap: 5000, hourlyCap: 500 },
  business: { minDelaySeconds: MIN_DELAY_SECONDS, dailyCap: 15000, hourlyCap: 1500 },
  ultimate: { minDelaySeconds: MIN_DELAY_SECONDS, dailyCap: null, hourlyCap: null },
};

/** Team-wide caps for one workspace, with admin Custom limits applied. null = unlimited. */
export interface ReplyTeamCaps {
  dailyCap: number | null;
  hourlyCap: number | null;
}

function capValue(value: unknown, fallback: number | null): number | null {
  if (value === null) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return fallback;
}

/**
 * Resolve the team-wide daily/hourly auto-reply caps. `limits` is the limits
 * object from public.workspace_limits(); missing keys fall back to the plan
 * tier, while an explicit null means unlimited.
 */
export function replyTeamCaps(
  plan: string | null | undefined,
  limits?: { autoReplyDailyCap?: unknown; autoReplyHourlyCap?: unknown } | null,
): ReplyTeamCaps {
  const base = TIER_LIMITS[replyTier(plan)];
  return {
    dailyCap: limits && Object.prototype.hasOwnProperty.call(limits, 'autoReplyDailyCap')
      ? capValue(limits.autoReplyDailyCap, base.dailyCap)
      : base.dailyCap,
    hourlyCap: limits && Object.prototype.hasOwnProperty.call(limits, 'autoReplyHourlyCap')
      ? capValue(limits.autoReplyHourlyCap, base.hourlyCap)
      : base.hourlyCap,
  };
}

export function isFreePlan(plan: string | null | undefined): boolean {
  return !plan || plan === 'free';
}

export function replyTier(plan: string | null | undefined): ReplyTier {
  if (!plan) return 'free';
  // An unknown plan name gets the smallest paid limits.
  return Object.prototype.hasOwnProperty.call(TIER_LIMITS, plan) ? (plan as ReplyTier) : 'solo';
}

/** Rules a workspace may use: all of them on paid, the top few on free. */
export function usableRules(rules: AutoReplyRule[], plan: string | null | undefined): AutoReplyRule[] {
  return isFreePlan(plan) ? rules.slice(0, FREE_RULE_LIMIT) : rules;
}

/** Seconds to wait before sending: never below the plan's minimum. */
export function effectiveDelaySeconds(rule: Pick<AutoReplyRule, 'delay_seconds'>, plan: string | null | undefined): number {
  const own = Math.max(0, rule.delay_seconds || 0);
  return Math.max(own, TIER_LIMITS[replyTier(plan)].minDelaySeconds);
}

/** Seconds before the DM half of a 'both' rule: the same wait again, counted
 *  from the public reply being sent (so reply at T, DM at T+T). */
export function effectiveDmDelaySeconds(
  rule: Pick<AutoReplyRule, 'delay_seconds' | 'dm_delay_seconds'>,
  plan: string | null | undefined,
): number {
  return effectiveDelaySeconds(rule, plan);
}

/* ------------------------------ target loading ---------------------------- */

export interface TargetContext {
  kind: TargetKind;
  id: string;
  workspaceId: string;
  channelId: string;
  platform: string;
  body: string;
  createdAt: string;
  authorName: string | null;
  authorKey: string;
  externalId: string;
  conversationId: string | null;
  participantName: string | null;
  externalPostId: string | null;
  parentExternalId: string | null;
  /** Stars (1-5) when the comment is a Google review; null otherwise. */
  rating?: number | null;
}

export async function loadTarget(kind: TargetKind, id: string): Promise<TargetContext | null> {
  if (kind === 'comment') {
    const rows = await rest<any[]>(
      `/rest/v1/comments?id=eq.${q(id)}` +
        `&select=id,workspace_id,channel_id,platform,external_id,external_post_id,parent_external_id,` +
        `author_name,author_external_id,body,created_at,is_own,status,rating,kind`,
    );
    const r = rows?.[0];
    // Mentions (p251) are someone else's post: never auto-answered.
    if (!r || r.is_own || r.status !== 'new' || r.kind === 'mention') return null;
    const authorName = r.author_name ? String(r.author_name) : null;
    const authorExternalId = r.author_external_id ? String(r.author_external_id) : null;
    return {
      kind,
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      channelId: String(r.channel_id),
      platform: String(r.platform),
      body: String(r.body ?? ''),
      createdAt: String(r.created_at ?? new Date().toISOString()),
      authorName,
      authorKey: commentAuthorKey({
        id: String(r.id),
        platform: r.platform,
        authorName,
        authorExternalId,
      }),
      externalId: String(r.external_id ?? ''),
      conversationId: null,
      participantName: null,
      externalPostId: r.external_post_id ? String(r.external_post_id) : null,
      parentExternalId: r.parent_external_id ? String(r.parent_external_id) : null,
      rating: typeof r.rating === 'number' ? r.rating : null,
    };
  }

  const rows = await rest<any[]>(
    `/rest/v1/messages?id=eq.${q(id)}&select=id,conversation_id,direction,body,sent_at,status`,
  );
  const m = rows?.[0];
  if (!m || m.direction !== 'in') return null;

  const convRows = await rest<any[]>(
    `/rest/v1/conversations?id=eq.${q(String(m.conversation_id))}` +
      `&select=id,workspace_id,channel_id,platform,external_id,participant_external_id,participant_name`,
  );
  const conv = convRows?.[0];
  if (!conv) return null;

  const participantName = conv.participant_name ? String(conv.participant_name) : null;
  const participantId = conv.participant_external_id
    ? String(conv.participant_external_id)
    : String(conv.id);
  return {
    kind,
    id: String(m.id),
    workspaceId: String(conv.workspace_id),
    channelId: String(conv.channel_id),
    platform: String(conv.platform),
    body: String(m.body ?? ''),
    createdAt: String(m.sent_at ?? new Date().toISOString()),
    authorName: participantName,
    authorKey: `conv:${participantId}`,
    externalId: String(conv.external_id ?? ''),
    conversationId: String(conv.id),
    participantName,
    externalPostId: null,
    parentExternalId: null,
  };
}

/**
 * The ids one post goes by. A post Sosial sent can be stored under the id the
 * network gave when it was published, while the post list (where people pick
 * posts for a rule) shows another one, as Facebook does for photos and reels.
 */
async function postIdsOf(target: TargetContext): Promise<string[]> {
  const id = target.externalPostId;
  if (!id) return [];
  const sent = await rest<{ id: string }[]>(
    `/rest/v1/post_targets?channel_id=eq.${q(target.channelId)}&remote_id=eq.${q(id)}&select=id&limit=1`,
  );
  if (!sent?.[0]) return [id];
  const listed = await rest<{ external_id: string }[]>(
    `/rest/v1/channel_posts?channel_id=eq.${q(target.channelId)}&post_target_id=eq.${q(sent[0].id)}&select=external_id`,
  );
  return [id, ...(listed ?? []).map((r) => String(r.external_id))];
}

interface RulePick {
  rule: AutoReplyRule;
  escalated: boolean;
}

const onChosenPosts = (r: AutoReplyRule) => (r.only_posts?.length ? 1 : 0);

/**
 * First matching rule wins; escalation keywords always win over a match.
 * postIds: every id the commented post is known by (null for a message, which
 * chosen posts do not limit). At the same priority a rule for chosen posts
 * goes before a rule for every post.
 */
export function pickRule(
  rules: AutoReplyRule[],
  body: string,
  channelId: string,
  postIds: string[] | null = null,
): RulePick | null {
  const candidates = rules
    .filter((r) => !r.channel_id || r.channel_id === channelId)
    .filter((r) => !postIds || !r.only_posts?.length || r.only_posts.some((id) => postIds.includes(id)))
    .sort((a, b) => b.priority - a.priority || onChosenPosts(b) - onChosenPosts(a));
  for (const rule of candidates) {
    if (matchesKeywords(body, rule.escalate_keywords, 'word', 'any')) {
      return { rule, escalated: true };
    }
  }
  for (const rule of candidates) {
    if (matchesKeywords(body, rule.keywords, rule.match_mode, rule.keyword_mode)) {
      return { rule, escalated: false };
    }
  }
  return null;
}

/* -------------------------------- guardrails ------------------------------ */

export async function humanAlreadyReplied(target: TargetContext): Promise<boolean> {
  if (target.kind === 'comment') {
    const rows = await rest<{ id: string }[]>(
      `/rest/v1/comments?parent_external_id=eq.${q(target.externalId)}&is_own=eq.true&select=id&limit=1`,
    );
    return !!rows?.length;
  }
  // Only an outbound message newer than this inbound one counts: any older
  // reply in the thread is ordinary history, not a takeover.
  const rows = await rest<{ id: string }[]>(
    `/rest/v1/messages?conversation_id=eq.${q(String(target.conversationId))}` +
      `&direction=eq.out&sent_at=gt.${q(target.createdAt)}&select=id&limit=1`,
  );
  return !!rows?.length;
}

/** True when the target is a reply inside a third-party thread we should not join. */
export async function isSomeoneElsesThread(target: TargetContext): Promise<boolean> {
  if (target.kind !== 'comment' || !target.parentExternalId) return false;
  const rows = await rest<{ is_own: boolean }[]>(
    `/rest/v1/comments?platform=eq.${q(target.platform)}` +
      `&external_id=eq.${q(target.parentExternalId)}&select=is_own&limit=1`,
  );
  // Unknown parent: allow (it may be a comment the sweep has not stored yet).
  return !!rows?.length && rows[0].is_own === false;
}

async function forbiddenReason(
  target: TargetContext,
  rule: AutoReplyRule,
  eventId: string,
  plan: string,
  caps?: ReplyTeamCaps | null,
): Promise<string | null> {
  const ageMs = Date.now() - Date.parse(target.createdAt);
  const ageMinutes = Number.isFinite(ageMs) ? Math.max(0, ageMs / 60_000) : 0;
  if (ageMinutes > rule.max_age_minutes) {
    return `Too old to answer (${Math.round(ageMinutes)} min, limit ${rule.max_age_minutes}).`;
  }

  if (target.kind === 'message' && (target.platform === 'facebook' || target.platform === 'instagram')) {
    // Meta's messaging window: replying outside 24h is rejected by the API.
    if (ageMinutes > 24 * 60) return 'Outside the 24-hour messaging window.';
  }

  if (await isSomeoneElsesThread(target)) {
    return 'Comment is a reply in someone else’s thread.';
  }

  if (await humanAlreadyReplied(target)) {
    return target.kind === 'comment'
      ? 'Your team already replied to this comment.'
      : 'Your team already replied in this conversation.';
  }

  if (rule.first_reply_only && target.kind === 'message') {
    const rows = await rest<{ id: string }[]>(
      `/rest/v1/messages?conversation_id=eq.${q(String(target.conversationId))}` +
        `&direction=eq.out&select=id&limit=1`,
    );
    if (rows?.length) return 'Not the first message in this conversation.';
  }

  const daily = await eventCount(
    eventId,
    `workspace_id=eq.${q(target.workspaceId)}&rule_id=eq.${q(rule.id)}` +
      `&created_at=gte.${q(isoSince(24 * 60))}`,
    rule.daily_cap,
  );
  if (daily >= rule.daily_cap) return `Daily limit reached (${rule.daily_cap}).`;

  const tier = replyTier(plan);
  const baseLimits = TIER_LIMITS[tier];
  const limits = caps ?? baseLimits;
  const customCaps =
    !!caps && (caps.dailyCap !== baseLimits.dailyCap || caps.hourlyCap !== baseLimits.hourlyCap);
  if (limits.dailyCap != null) {
    // One daily budget for the whole team, across every rule and channel.
    const teamDaily = await eventCount(
      eventId,
      `workspace_id=eq.${q(target.workspaceId)}&created_at=gte.${q(isoSince(24 * 60))}`,
      limits.dailyCap,
    );
    if (teamDaily >= limits.dailyCap) {
      if (customCaps) {
        return `Daily limit reached (${limits.dailyCap} auto-replies a day).`;
      }
      return tier === 'free'
        ? `Free plan limit reached (${limits.dailyCap} auto-replies a day). Upgrade for ${TIER_LIMITS.solo.dailyCap} a day or more.`
        : `Daily plan limit reached (${limits.dailyCap} auto-replies a day).${tier === 'business' ? '' : ' A bigger plan allows more.'}`;
    }
  }

  if (target.kind === 'comment' && target.externalPostId) {
    const perPost = await eventCount(
      eventId,
      `workspace_id=eq.${q(target.workspaceId)}&channel_id=eq.${q(target.channelId)}` +
        `&external_post_id=eq.${q(target.externalPostId)}&created_at=gte.${q(isoSince(24 * 60))}`,
      rule.per_post_cap,
    );
    if (perPost >= rule.per_post_cap) return `Per-post limit reached (${rule.per_post_cap}).`;
  }

  // Team-wide safety net against a viral post or a loop flooding replies.
  if (limits.hourlyCap != null) {
    const hourly = await eventCount(
      eventId,
      `workspace_id=eq.${q(target.workspaceId)}&created_at=gte.${q(isoSince(60))}`,
      limits.hourlyCap,
    );
    if (hourly >= limits.hourlyCap) return `Team limit reached (${limits.hourlyCap} auto-replies an hour).`;
  }

  // Counted per rule: a reply about the price must not mute the opening hours.
  if (rule.cooldown_minutes > 0) {
    const recent = await eventCount(
      eventId,
      `workspace_id=eq.${q(target.workspaceId)}&rule_id=eq.${q(rule.id)}&author_key=eq.${q(target.authorKey)}` +
        `&created_at=gte.${q(isoSince(rule.cooldown_minutes))}`,
      1,
    );
    if (recent >= 1) return `This person already got this rule’s reply (cooldown ${rule.cooldown_minutes} min).`;
  }

  return null;
}

/* ------------------------------- job handler ------------------------------ */

export async function handleAutoReply(job: Job): Promise<void> {
  const kind = String(job.payload?.target_kind ?? '') as TargetKind;
  const targetId = String(job.payload?.target_id ?? '');
  if ((kind !== 'comment' && kind !== 'message') || !targetId) {
    throw new Error(`job ${job.id}: auto_reply needs target_kind + target_id`);
  }

  const target = await loadTarget(kind, targetId);
  if (!target) {
    debug(`auto_reply ${kind} ${targetId}: gone, handled or not inbound`);
    return;
  }
  // Channel-switch beta: parked inactive accounts do not auto-reply until
  // switched back on.
  const chRows = await rest<{ status?: string }[]>(
    `/rest/v1/connected_channels?id=eq.${q(target.channelId)}&select=status`,
  ).catch(() => null);
  if (chRows?.[0] && chRows[0].status !== 'connected') {
    debug(`auto_reply ${kind} ${targetId}: channel is ${chRows[0].status}, skipped`);
    return;
  }

  const settings = await loadSettings(target.workspaceId);
  if (settings.paused) {
    debug(`auto_reply ${kind} ${targetId}: workspace paused`);
    return;
  }

  const allRules = await loadRules(target.workspaceId, kind === 'comment' ? 'comments' : 'messages');
  // No keyword rules: the inbox copilot (p203) may still draft an AI reply.
  if (!allRules.length) {
    await handleUnmatched(target);
    return;
  }

  // Free plans run with reduced limits (see FREE_* above) instead of being blocked.
  let plan = 'free';
  try {
    plan = String(await callRpc<string>('workspace_plan', { p_workspace_id: target.workspaceId }) ?? 'free');
  } catch (e: any) {
    warn(`auto_reply: plan read failed (${String(e?.message ?? e).slice(0, 120)})`);
  }
  let replyCaps: ReplyTeamCaps | null = null;
  try {
    const eff = await callRpc<{ limits?: Record<string, unknown> } | null>('workspace_limits', {
      p_workspace_id: target.workspaceId,
    });
    if (eff && eff.limits && typeof eff.limits === 'object') {
      replyCaps = replyTeamCaps(plan, eff.limits as { autoReplyDailyCap?: unknown; autoReplyHourlyCap?: unknown });
    }
  } catch (e: any) {
    warn(`auto_reply: limits read failed (${String(e?.message ?? e).slice(0, 120)})`);
  }
  const rules = usableRules(allRules, plan);

  // Loop guard: another page's auto-responder quoting our reply back must not
  // start an endless back-and-forth.
  if (looksLikeOurReply(target.body, rules.flatMap((r) => [...responsesOf(r), ...dmResponsesOf(r)]))) {
    debug(`auto_reply ${kind} ${targetId}: looks like an automated reply, skipped (loop guard)`);
    return;
  }

  const postIds =
    kind !== 'comment' ? null : rules.some(onChosenPosts) ? await postIdsOf(target) : [];
  const pick = pickRule(rules, target.body, target.channelId, postIds);
  // Rules go first and stay predictable; only an unmatched message reaches
  // the AI. An escalation keyword match is left for a human, never the AI.
  if (!pick) {
    await handleUnmatched(target);
    return;
  }

  // p251: comment rules may answer by DM to the commenter, or both.
  const action = kind === 'comment' ? commentActionOf(pick.rule) : 'reply';
  const canDm = kind === 'comment' && providerCanDmCommenter(target.platform);
  const doReply = action !== 'dm' && providerCanReply(kind, target.platform);
  const doDm = action !== 'reply' && canDm;
  if (!doReply && !doDm) {
    debug(`auto_reply ${kind} ${targetId}: ${target.platform} cannot receive a ${action === 'dm' ? 'DM' : 'reply'}`);
    return;
  }

  // An inbox DM answered by a 'both' rule gets the DM text, not the public
  // comment reply (p261).
  // p262: rules with several responses rotate them fairly at random.
  const recent = responsesOf(pick.rule).length > 1 ? await recentRuleReplies(pick.rule.id, 10) : [];
  const textFor = (rule: AutoReplyRule) =>
    kind === 'message' && commentActionOf(rule) === 'both' ? pickResponse(dmResponsesOf(rule), []) : pickResponse(responsesOf(rule), recent);
  const replyText = textFor(pick.rule);
  if (!replyText) return;

  const vars = {
    name: target.authorName,
    handle: target.authorName,
    platform: target.platform,
    body: target.body,
  };
  const rendered = renderTemplate(replyText, vars);
  let sendText = rendered;

  let event = await insertEvent({
    workspace_id: target.workspaceId,
    rule_id: pick.rule.id,
    channel_id: target.channelId,
    target_kind: kind,
    target_id: target.id,
    conversation_id: target.conversationId,
    external_post_id: target.externalPostId,
    external_id: target.externalId,
    author_key: target.authorKey,
    target_preview: target.body.slice(0, 280),
    status: 'queued',
    reason: null,
    reply_text: rendered,
  });

  if (!event) {
    // Another run already claimed this target. A crashed run leaves it queued
    // without a job; those are safe to resume, finished ones are not.
    event = await loadEventByTarget(kind, target.id);
    if (!event) return;
    if (event.status !== 'queued' || event.job_id != null) {
      debug(`auto_reply ${kind} ${target.id}: already handled (${event.status})`);
      return;
    }
    if (event.rule_id && event.rule_id !== pick.rule.id) {
      const stored = await loadRule(event.rule_id);
      if (stored) pick.rule = stored;
    }
    sendText = renderTemplate(textFor(pick.rule), vars);
  }

  if (pick.escalated) {
    await finish(event.id, 'skipped', 'Escalation keyword matched, left for a human.');
    return;
  }

  if (settings.dry_run || pick.rule.dry_run) {
    await finish(event.id, 'skipped', 'Dry run, nothing was sent.');
    return;
  }

  const limit = replyLimit(kind, target.platform);
  if (sendText.length > limit) {
    await finish(event.id, 'skipped', `Reply is ${sendText.length - limit} characters over the ${limit} limit.`);
    return;
  }
  if (!sendText) {
    await finish(event.id, 'skipped', 'Reply text is empty after rendering.');
    return;
  }

  try {
    const reason = await forbiddenReason(target, pick.rule, event.id, plan, replyCaps);
    if (reason) {
      await finish(event.id, 'skipped', reason);
      return;
    }
  } catch (e: any) {
    await finish(event.id, 'failed', `Guardrail check failed: ${String(e?.message ?? e).slice(0, 160)}`);
    return;
  }

  const runAt = new Date(Date.now() + effectiveDelaySeconds(pick.rule, plan) * 1000).toISOString();
  const sendKind = kind === 'comment' ? (doReply ? 'reply_comment' : 'send_private_reply') : 'send_message';
  const payload =
    kind === 'comment'
      ? { channel_id: target.channelId, comment_id: target.id, text: sendText }
      : { channel_id: target.channelId, conversation_id: target.conversationId, text: sendText };

  // Both: the public reply carries the event; the DM rides along with its
  // own key so the event's status follows the public reply only. The DM wait
  // starts after the public reply, and the send gate keeps it ordered even if
  // the public reply is delayed.
  if (doReply && doDm) {
    const dmText = renderTemplate(pickResponse(dmResponsesOf(pick.rule), []), vars);
    const dmLimit = replyLimit('message', target.platform);
    if (!dmText) {
      warn(`auto_reply comment ${target.id}: DM text is empty, DM skipped`);
    } else if (dmText.length > dmLimit) {
      warn(`auto_reply comment ${target.id}: DM is ${dmText.length - dmLimit} characters over the ${dmLimit} limit, DM skipped`);
    } else {
      const dmRunAt = new Date(
        Date.parse(runAt) + effectiveDmDelaySeconds(pick.rule, plan) * 1000,
      ).toISOString();
      try {
        await callRpc<number>('enqueue_auto_reply_dm', {
          p_event: event.id,
          p_payload: { channel_id: target.channelId, comment_id: target.id, text: dmText },
          p_run_at: dmRunAt,
        });
        info(`auto_reply comment ${target.id}: DM queued at ${dmRunAt}`);
      } catch (e: any) {
        warn(`auto_reply comment ${target.id}: DM not queued (${String(e?.message ?? e).slice(0, 120)})`);
      }
    }
  }

  try {
    await callRpc<number>('enqueue_auto_reply_send', {
      p_event: event.id,
      p_kind: sendKind,
      p_payload: payload,
      p_run_at: runAt,
    });
    info(
      `auto_reply ${kind} ${target.id}: rule "${pick.rule.name}" queued via ${sendKind} at ${runAt}`,
    );
  } catch (e: any) {
    await finish(event.id, 'failed', `Could not queue the reply: ${String(e?.message ?? e).slice(0, 160)}`);
  }
}

async function loadEventByTarget(kind: TargetKind, targetId: string): Promise<EventRow | null> {
  const rows = await rest<EventRow[]>(
    `/rest/v1/auto_reply_events?target_kind=eq.${q(kind)}&target_id=eq.${q(targetId)}&select=*`,
  );
  return rows?.[0] ?? null;
}

/* -------------------------- send-time guard (sync) ------------------------ */

export interface SendGate {
  ok: boolean;
  reason?: string;
  /** This send is waiting on the public reply / its post-reply delay. */
  wait?: boolean;
  waitMs?: number;
}

async function cancelEvent(event: EventRow, reason: string): Promise<SendGate> {
  // Deliberately not swallowed: if the ledger cannot be updated the send job
  // must fail/retry instead of completing and being marked "sent" by the
  // job_queue trigger.
  await finish(event.id, 'canceled', reason);
  return { ok: false, reason };
}

/**
 * Re-check the world right before the delayed send. A teammate answering in
 * the 60-second delay, a paused workspace, a disabled rule or a deleted
 * comment must all win over a queued auto-reply.
 */
export async function autoReplySendAllowed(eventId: string): Promise<SendGate> {
  const event = await loadEvent(eventId);
  if (!event) return { ok: false, reason: 'Auto-reply event no longer exists.' };
  if (event.status !== 'queued') return { ok: false, reason: `Auto-reply is ${event.status}.` };

  const settings = await loadSettings(event.workspace_id);
  if (settings.paused) return cancelEvent(event, 'Automations were paused before sending.');
  if (settings.dry_run) return cancelEvent(event, 'Workspace is in dry-run mode.');

  const rule = event.rule_id ? await loadRule(event.rule_id) : null;
  if (!rule) return cancelEvent(event, 'Rule was deleted before sending.');
  if (!rule.enabled) return cancelEvent(event, 'Rule was disabled before sending.');
  if (rule.dry_run) return cancelEvent(event, 'Rule is in dry-run mode.');

  const target = await loadTarget(event.target_kind, event.target_id);
  if (!target) return cancelEvent(event, 'The comment/message is gone or already handled.');

  if (await humanAlreadyReplied(target)) {
    return cancelEvent(event, 'A teammate replied first.');
  }

  return { ok: true };
}

/**
 * Gate for the DM half of a "both" rule (p251). The public reply runs first
 * and owns the event; the DM only goes out after that reply is sent, after
 * the rule's post-reply wait. Waiting returns wait=true so the caller can
 * park the job without sending or losing it.
 */
export async function autoDmAllowed(eventId: string): Promise<SendGate> {
  const event = await loadEvent(eventId);
  if (!event) return { ok: false, reason: 'Auto-reply event no longer exists.' };
  if (event.status === 'queued') {
    return { ok: false, wait: true, waitMs: 5000, reason: 'The public reply has not been sent yet.' };
  }
  if (event.status !== 'sent') {
    return { ok: false, reason: `The public reply was ${event.status}.` };
  }
  const settings = await loadSettings(event.workspace_id);
  if (settings.paused || settings.dry_run) return { ok: false, reason: 'Automations are paused or in dry-run mode.' };
  const rule = event.rule_id ? await loadRule(event.rule_id) : null;
  if (!rule || !rule.enabled || rule.dry_run) return { ok: false, reason: 'The rule was deleted, disabled or set to dry run.' };
  if (commentActionOf(rule) !== 'both') return { ok: false, reason: 'The rule no longer sends a DM.' };
  const sentAt = event.sent_at ? Date.parse(event.sent_at) : NaN;
  const delaySec = Math.max(0, rule.delay_seconds || 0);
  if (Number.isFinite(sentAt) && delaySec > 0) {
    const readyAt = sentAt + delaySec * 1000;
    const remaining = readyAt - Date.now();
    if (remaining > 0) {
      return { ok: false, wait: true, waitMs: remaining, reason: 'Waiting after the public reply before sending the DM.' };
    }
  }
  return { ok: true };
}

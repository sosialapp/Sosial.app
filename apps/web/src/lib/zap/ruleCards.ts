import { DM_COMMENTER_PROVIDERS } from '@/lib/directMessages';
import { channelLabel, providerCanReply, validateRuleInput, type AutoReplyChannel, type RuleValues } from '@/lib/autoReply';

/**
 * Zap automation setup (docs/zap-plan.md, Phase 3): the owner says what they
 * want in plain words, zap-agent drafts rules, and this file checks every
 * draft exactly like a rule saved by hand (validateRuleInput) plus what the
 * channel can do and what the facts say. A card that fails is dropped with
 * the reason. Cards are proposals: nothing is saved as a rule here.
 */

export interface RuleChannelInfo {
  label: string;
  comments: boolean;
  messages: boolean;
  dm_commenter: boolean;
}

export function channelInfo(ch: AutoReplyChannel): RuleChannelInfo {
  return {
    label: channelLabel(ch),
    comments: providerCanReply('comment', ch.provider),
    messages: providerCanReply('message', ch.provider),
    dm_commenter: DM_COMMENTER_PROVIDERS.has(ch.provider),
  };
}

/** Which posts the owner meant: every post, the newest one, or ones they pick on screen. */
export type CardPosts = 'all' | 'latest' | 'choose';

export interface RuleCard {
  channel_label: string;
  rule: RuleValues;
  posts: CardPosts;
}

/** At most this many cards from one request. */
export const MAX_RULE_CARDS = 6;

/* Mirror of apps/worker/src/zapSkills.ts (urlsIn, unknownUrl, unknownAmount). */
const URLS = /\bhttps?:\/\/[^\s<>"')\]]+|\bwww\.[^\s<>"')\]]+|(?<![@\p{L}\p{N}.-])(?:[a-z0-9-]+\.)+(?:com|app|net|org|io|shop|store|link|ly|my|me|co|id|sg)\b(?:\/[^\s<>"')\]]*)?/giu;
export const urlsIn = (t: string) => (t.match(URLS) ?? []).map((u) => u.replace(/[.,!?;:]+$/, ''));
const urlKey = (u: string) => {
  const s = u.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/+$/, '');
  const i = s.search(/[/?#]/);
  return i < 0 ? s.toLowerCase() : s.slice(0, i).toLowerCase() + s.slice(i);
};
const MONEY = /(?:rm|usd|myr|sgd|idr|eur|gbp|rp|us\$|\$|€|£|¥|₹|₩)\s?\d[\d.,]*|\d[\d.,]*\s?(?:%|percent|usd|myr|sgd|dollars?|ringgit|euros?|rupiah)(?![\p{L}])/giu;
const amount = (s: string) => s.replace(/[^\d.,]/g, '').replace(/[.,]+$/, '').replace(/[.,]00$/, '').replace(/[.,]/g, '');

/** Why a text can't go into a rule, or null. `known` = the request plus facts. */
export function ruleTextProblem(text: string, known: string, isPublic: boolean): string | null {
  if (/\[(?:name|link|phone|email|handle|number)\]/i.test(text)) return 'It still has a blank to fill in.';
  if (/\{\{\s*(?!first_name\b|name\b)[a-z_]+\s*\}\}/i.test(text)) return 'It uses a tag Sosial does not fill in.';
  const links = urlsIn(text);
  if (isPublic && links.some((u) => /^(https?:|www\.)/i.test(u) || u.includes('/'))) return 'A public reply would contain a link.';
  const keys = new Set(urlsIn(known).map(urlKey));
  const hosts = new Set([...keys].map((k) => k.split(/[/?#]/)[0]));
  for (const u of links) {
    const k = urlKey(u);
    if (!keys.has(k) && !(k === k.split(/[/?#]/)[0] && hosts.has(k))) return `It uses an address you did not give (${u.slice(0, 80)}).`;
  }
  const ok = new Set((known.match(/\d[\d.,]*/g) ?? []).map(amount));
  for (const m of text.match(MONEY) ?? []) if (!ok.has(amount(m))) return `It gives an amount you did not give (${m.trim()}).`;
  return null;
}

/** The AI's draft → checked cards, one per rule and channel. */
export function readRuleCards(
  raw: unknown,
  channels: (AutoReplyChannel & RuleChannelInfo)[],
  known: string,
): { cards: RuleCard[]; question: string; dropped: string[] } {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const question = typeof r.question === 'string' ? r.question.trim().slice(0, 300) : '';
  const cards: RuleCard[] = [];
  const dropped: string[] = [];
  for (const d of (Array.isArray(r.rules) ? r.rules : []).slice(0, 3) as Record<string, unknown>[]) {
    if (!d || typeof d !== 'object') continue;
    const name = typeof d.name === 'string' ? d.name : 'Rule';
    const picks = (Array.isArray(d.channels) ? d.channels : [])
      .map((n) => (Number.isInteger(n) ? channels[(n as number) - 1] : undefined))
      .filter((c): c is AutoReplyChannel & RuleChannelInfo => !!c);
    if (!picks.length) dropped.push(`${name}: no channel picked.`);
    for (const ch of [...new Set(picks)]) {
      if (cards.length >= MAX_RULE_CARDS) break;
      const scope = d.scope === 'messages' ? 'messages' : 'comments';
      const action = scope === 'comments' && d.comment_action === 'both' ? 'both' : 'reply';
      const where = `${name} on ${ch.label}`;
      if (scope === 'comments' ? !ch.comments : !ch.messages) {
        dropped.push(`${where}: this channel can't reply to ${scope}.`);
        continue;
      }
      if (action === 'both' && !ch.dm_commenter) {
        dropped.push(`${where}: this channel can't DM people who comment.`);
        continue;
      }
      const parsed = validateRuleInput({
        name: d.name,
        scope,
        channel_id: ch.id,
        match_mode: d.match_mode,
        keywords: d.keywords,
        keyword_mode: d.keyword_mode,
        reply_text: d.reply_text,
        reply_variants: d.reply_variants,
        comment_action: action,
        dm_text: action === 'both' ? d.dm_text : null,
        delay_seconds: d.delay_seconds,
        first_reply_only: d.first_reply_only === true,
        escalate_keywords: d.escalate_keywords,
        // A rule Zap drafts never fires by surprise: it starts as a dry run.
        enabled: true,
        dry_run: true,
      });
      if (!parsed.ok) {
        dropped.push(`${where}: ${parsed.error}`);
        continue;
      }
      const v = parsed.value;
      const isPublic = scope === 'comments';
      const problem =
        [v.reply_text, ...(v.reply_variants ?? [])].map((t) => ruleTextProblem(t, known, isPublic)).find(Boolean) ??
        [v.dm_text ?? "", ...(v.dm_variants ?? [])].filter(Boolean).map((t) => ruleTextProblem(t, known, false)).find(Boolean) ??
        null;
      if (problem) {
        dropped.push(`${where}: ${problem}`);
        continue;
      }
      const posts: CardPosts = scope === 'comments' && (d.posts === 'latest' || d.posts === 'choose') ? d.posts : 'all';
      cards.push({ channel_label: ch.label, rule: v, posts });
    }
  }
  return { cards, question, dropped };
}

/**
 * Zap skills, the deterministic half (docs/zap-plan.md, Phase 3): what may be
 * learned from past writing, what counts as a fact, when a post should go out,
 * and whether a drafted post is fit to show the owner.
 *
 * Pure: no network and no clock unless passed in (zapSkills.test.ts).
 */
import { isGenericAuthorName, looksLikeOurReply, normalizeMatchText } from './autoReply';
import { bannedWordHit, stripDashes } from './zapGuard';

/* ------------------------------------------------------- personal details */

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/giu;
const LINK = /\bhttps?:\/\/\S+|\bwww\.\S+/gi;
const HANDLE = /(?<![\p{L}\p{N}])@[\p{L}\p{N}_][\p{L}\p{N}_.-]*/gu;
const PHONE = /(?<![\p{L}\p{N}])\+?\(?\d[\d\s()-]{7,}\d/gu;
const LONG_NUMBER = /\d{5,}/g;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Emails, links, phone numbers, handles, long numbers and this person's name
 *  out, before anything is stored as an example. */
export function maskPersonal(text: string, person: string | null | undefined): string {
  let t = text
    .replace(EMAIL, '[email]')
    .replace(LINK, '[link]')
    .replace(HANDLE, '[handle]')
    .replace(PHONE, (m) => (m.replace(/\D/g, '').length >= 9 || m.startsWith('+') ? '[phone]' : m))
    .replace(LONG_NUMBER, '[number]');
  if (!isGenericAuthorName(person)) {
    const name = String(person).replace(/^@/, '').trim();
    const parts = [name, ...name.split(/[\s._-]+/)].filter((p) => p.length >= 3).sort((a, b) => b.length - a.length);
    for (const p of new Set(parts)) {
      t = t.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(p)}(?![\\p{L}\\p{N}])`, 'giu'), '[name]');
    }
  }
  return t.replace(/(\[name\])(?:\s+\[name\])+/g, '$1').trim();
}

/** A removed-detail mark that leaked into something Zap wrote. */
export function hasPlaceholder(text: string): boolean {
  return /\[(?:name|link|phone|email|handle|number)\]|\{\{?\s*\w+\s*\}?\}/i.test(text);
}

/* ------------------------------------------------------------- learning */

export interface VoiceSources {
  dms: RawReply[];
  comments: RawReply[];
  captions: { id: string; channel_id: string; provider: string; said: string; said_at: string; score: number }[];
  automated: string[];
}
interface RawReply {
  id: string;
  channel_id: string;
  said: string;
  asked: string;
  said_at: string;
  person: string | null;
}
export interface LearnedExample {
  channel_id: string;
  source: 'dm' | 'comment' | 'caption';
  source_id: string;
  asked: string;
  said: string;
  score: number;
  said_at: string;
}

export const VOICE_REPLIES = 50;
export const VOICE_CAPTIONS = 50;

const FOOTER = /\s*Schedule with\s*⚡?\s*Sosial(?:\.app)?\s*$/iu;
const ENTITIES: Record<string, string> = { '&amp;': '&', '&#39;': "'", '&quot;': '"', '&lt;': '<', '&gt;': '>' };
const clean = (s: string) =>
  String(s ?? '')
    .replace(/&(?:amp|#39|quot|lt|gt);/g, (m) => ENTITIES[m] ?? m)
    .replace(/<{3,}|>{3,}/g, '')
    .trim();

const words = (s: string) =>
  new Set(normalizeMatchText(s).replace(/https?:\/\/\S+/g, ' ').split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3));

/** The same thing said again (reposts, the same caption on another network). */
export function sameText(a: string, b: string, threshold = 0.6): boolean {
  const na = normalizeMatchText(a);
  const nb = normalizeMatchText(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const A = words(a);
  const B = words(b);
  if (Math.min(A.size, B.size) < 5) return false;
  let hit = 0;
  for (const w of A) if (B.has(w)) hit++;
  return hit / (A.size + B.size - hit) >= threshold;
}

/** The owner's own replies and captions, cleaned. Texts Sosial sent by itself
 *  are left out: Zap must learn the person, not the robot. */
export function pickExamples(src: VoiceSources): LearnedExample[] {
  const automated = (src.automated ?? []).filter((t) => typeof t === 'string');
  const sentByUs = new Set(automated.map((t) => normalizeMatchText(t)).filter(Boolean));
  const out: LearnedExample[] = [];

  for (const [source, rows] of [['dm', src.dms], ['comment', src.comments]] as const) {
    const said = new Map<string, number>();
    let n = 0;
    for (const r of rows ?? []) {
      if (n >= VOICE_REPLIES) break;
      const text = clean(r.said);
      if (!text || /\byou can ignore this\b/i.test(text)) continue;
      if (sentByUs.has(normalizeMatchText(text)) || looksLikeOurReply(text, automated)) continue;
      const masked = maskPersonal(text, r.person).slice(0, 1500);
      if (!masked.replace(/\[\w+\]/g, '').trim()) continue;
      // A canned "yes" teaches nothing the third time.
      const key = masked.toLowerCase();
      const seen = said.get(key) ?? 0;
      if (seen >= 2) continue;
      said.set(key, seen + 1);
      n++;
      out.push({
        channel_id: r.channel_id, source, source_id: r.id,
        asked: maskPersonal(clean(r.asked), r.person).slice(0, 800), said: masked, score: 0, said_at: r.said_at,
      });
    }
  }

  // Captions: half the newest, half the best, never the same one twice.
  const captions = (src.captions ?? [])
    .map((c) => ({ ...c, said: clean(c.said).replace(FOOTER, '').trim() }))
    .filter((c) => c.said.length >= 15);
  const kept: typeof captions = [];
  const take = (list: typeof captions, upTo: number) => {
    for (const c of list) {
      if (kept.length >= upTo) return;
      if (!kept.some((k) => sameText(k.said, c.said))) kept.push(c);
    }
  };
  take(captions, VOICE_CAPTIONS / 2);
  take([...captions].sort((a, b) => b.score - a.score), VOICE_CAPTIONS);
  for (const c of kept) {
    out.push({
      channel_id: c.channel_id, source: 'caption', source_id: c.id, asked: '',
      said: c.said.slice(0, 2000), score: Number(c.score) || 0, said_at: c.said_at,
    });
  }
  return out;
}

const captionKey = (t: string) => normalizeMatchText(clean(t).replace(FOOTER, ''));

/** The sources without posts Zap drafted, or Zap would slowly learn from itself. */
export function withoutZapPosts(src: VoiceSources, zapWrote: string[]): VoiceSources {
  const ours = new Set(zapWrote.map(captionKey).filter(Boolean));
  return { ...src, captions: (src.captions ?? []).filter((c) => !ours.has(captionKey(c.said))) };
}

/** Every text the owner wrote, for counting how they really spell: replies,
 *  and posts per network. Texts Sosial sent by itself are left out. */
export function spellingSamples(src: VoiceSources): { scope: string; text: string }[] {
  const automated = (src.automated ?? []).filter((t) => typeof t === 'string');
  const ours = new Set(automated.map(captionKey).filter(Boolean));
  const out: { scope: string; text: string }[] = [];
  const seen = new Set<string>();
  const add = (scope: string, raw: string) => {
    const text = clean(raw).replace(FOOTER, '').trim();
    const key = normalizeMatchText(text);
    if (!key || ours.has(key) || seen.has(`${scope}|${key}`)) return;
    seen.add(`${scope}|${key}`);
    out.push({ scope, text });
  };
  for (const c of src.captions ?? []) add(c.provider, c.said);
  for (const r of [...(src.dms ?? []), ...(src.comments ?? [])]) {
    if (!looksLikeOurReply(clean(r.said), automated)) add('replies', maskPersonal(clean(r.said), r.person));
  }
  return out;
}

export interface OwnPost { provider: string; said: string; score: number; said_at: string }

/** The owner's own posts to copy the style of, per network: mostly the newest,
 *  plus the two that did best. */
export function postSamples(posts: OwnPost[], networks: string[]): Record<string, string[]> {
  const each = networks.length <= 2 ? 8 : 4;
  const out: Record<string, string[]> = {};
  for (const p of networks) {
    const mine = posts.filter((x) => x.provider === p);
    const best = [...mine].sort((a, b) => b.score - a.score).slice(0, 2);
    const newest = [...mine].sort((a, b) => b.said_at.localeCompare(a.said_at));
    const texts = [...new Set([...newest.slice(0, each - best.length), ...best, ...newest].map((x) => x.said.slice(0, 500)))].slice(0, each);
    if (texts.length) out[p] = texts;
  }
  return out;
}

const median = (n: number[]) => (n.length ? [...n].sort((a, b) => a - b)[Math.floor(n.length / 2)] : 0);
const EMOJI = /\p{Extended_Pictographic}/u;

/** Counted, not guessed: these lines lead the profile. */
export function measuredLines(examples: LearnedExample[]): string {
  const part = (list: LearnedExample[], what: string) => {
    if (!list.length) return `- No ${what} to learn from yet.`;
    const pct = (f: (t: string) => boolean) => Math.round((list.filter((e) => f(e.said)).length / list.length) * 100);
    return (
      `- ${list.length} ${what}: usually about ${median(list.map((e) => e.said.length))} characters; ` +
      `${pct((t) => EMOJI.test(t))}% use emoji, ${pct((t) => /(^|\s)#[\p{L}\p{N}_]/u.test(t))}% hashtags, ` +
      `${pct((t) => /!/.test(t))}% an exclamation mark, ${pct((t) => /^\p{Ll}/u.test(t))}% start in lower case.`
    );
  };
  return [part(examples.filter((e) => e.source !== 'caption'), 'replies'), part(examples.filter((e) => e.source === 'caption'), 'captions')].join('\n');
}

/* ---------------------------------------------------------------- facts */

interface LinkPageFacts {
  handle?: string | null;
  form_code?: string | null;
  title?: string | null;
  bio?: string | null;
  blocks?: {
    kind: string; title?: string | null; subtitle?: string | null; url?: string | null; price?: string | null;
    faq?: unknown; place?: string | null;
  }[];
}

/** Published link pages → plain lines the AI may quote. */
export function factsText(pages: unknown, site: string, max = 5000): string {
  const out: string[] = [];
  const one = (v: unknown, n = 300) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');
  for (const p of (Array.isArray(pages) ? pages : []) as LinkPageFacts[]) {
    const address = p.form_code ? `${site}/f/${p.form_code}` : p.handle ? `${site}/@${p.handle}` : '';
    const title = one(p.title) === 'Your name here' ? '' : one(p.title);
    out.push(`${p.form_code ? 'Form page' : 'Link page'}${title ? ` "${title}"` : ''}: ${address}`);
    if (one(p.bio)) out.push(`About: ${one(p.bio, 500)}`);
    for (const b of p.blocks ?? []) {
      const name = [one(b.title), one(b.subtitle)].filter(Boolean).join('. ');
      const url = one(b.url, 500);
      if (b.kind === 'product' && name) out.push(`Product: ${name}${one(b.price) ? `. Price: ${one(b.price)}` : ''}${url ? `. Link: ${url}` : ''}`);
      else if (b.kind === 'link' && name && url) out.push(`Link: ${name}: ${url}`);
      else if (b.kind === 'map' && one(b.place)) out.push(`Location: ${one(b.place)}`);
      else if (b.kind === 'faq' && Array.isArray(b.faq)) {
        for (const f of b.faq as { q?: unknown; a?: unknown }[]) {
          if (one(f?.q) && one(f?.a)) out.push(`Q: ${one(f.q)} A: ${one(f.a, 800)}`);
        }
      }
    }
  }
  let text = '';
  for (const l of out) {
    if (text.length + l.length + 1 > max) break;
    text += (text ? '\n' : '') + l;
  }
  return text;
}

const URLS = /\bhttps?:\/\/[^\s<>"')\]]+|\bwww\.[^\s<>"')\]]+|(?<![@\p{L}\p{N}.-])(?:[a-z0-9-]+\.)+(?:com|app|net|org|io|shop|store|link|ly|my|me|co|id|sg)\b(?:\/[^\s<>"')\]]*)?/giu;

/** Every web address in a text, trailing punctuation off. */
export function urlsIn(text: string): string[] {
  return (text.match(URLS) ?? []).map((u) => u.replace(/[.,!?;:]+$/, ''));
}

function urlKey(u: string): string {
  const s = u.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/+$/, '');
  const i = s.search(/[/?#]/);
  return i < 0 ? s.toLowerCase() : s.slice(0, i).toLowerCase() + s.slice(i);
}

/** The first address in the text that the facts don't contain, or null. */
export function unknownUrl(text: string, known: string): string | null {
  const keys = new Set(urlsIn(known).map(urlKey));
  for (const u of urlsIn(text)) {
    const k = urlKey(u);
    // "social.example.com" alone is fine when the facts link to a page on it.
    if (!keys.has(k) && !(k === k.split(/[/?#]/)[0] && [...keys].some((x) => x.split(/[/?#]/)[0] === k))) return u;
  }
  return null;
}

/** A tappable link (an address with a scheme, www or a path), not just a name
 *  like "social.example.com". */
export function hasLink(text: string): boolean {
  return urlsIn(text).some((u) => /^(https?:|www\.)/i.test(u) || u.includes('/'));
}

const MONEY = /(?:rm|usd|myr|sgd|idr|eur|gbp|rp|us\$|\$|€|£|¥|₹|₩)\s?\d[\d.,]*|\d[\d.,]*\s?(?:%|percent|usd|myr|sgd|dollars?|ringgit|euros?|rupiah)(?![\p{L}])/giu;
const amount = (s: string) => {
  const n = s.replace(/[^\d.,]/g, '').replace(/[.,]+$/, '');
  return n.replace(/[.,]00$/, '').replace(/[.,]/g, '');
};

/** The first price or percentage the facts don't contain, or null. */
export function unknownAmount(text: string, known: string): string | null {
  const ok = new Set((known.match(/\d[\d.,]*/g) ?? []).map(amount));
  for (const m of text.match(MONEY) ?? []) if (!ok.has(amount(m))) return m.trim();
  return null;
}

/** Why a text can't be trusted as written, or null. */
export function factProblem(text: string, known: string, isPublicReply: boolean): string | null {
  if (hasPlaceholder(text)) return 'The text still has a blank to fill in.';
  if (isPublicReply && hasLink(text)) return 'The public reply contained a link.';
  const url = unknownUrl(text, known);
  if (url) return `The text uses an address that is not in your facts (${url.slice(0, 80)}).`;
  const money = unknownAmount(text, known);
  if (money) return `The text gives an amount that is not in your facts (${money.slice(0, 30)}).`;
  return null;
}

/** Links worth counting: real web addresses, not already Sosial short links. */
export function trackable(text: string, site: string): string[] {
  return [...new Set(urlsIn(text).filter((u) => /^https?:\/\//i.test(u) && !u.toLowerCase().startsWith(`${site.toLowerCase()}/s/`)))];
}

/* ------------------------------------------------------------- calendar */

export interface HourCell { d: number; h: number; r: number; n: number }

export function seedOf(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Local wall time in a timezone → the UTC instant. */
export function zonedToUtc(day: string, hour: number, minute: number, tz: string): Date {
  const wall = Date.parse(`${day}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00Z`);
  const offset = (at: number) => {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
      }).formatToParts(new Date(at)).map((x) => [x.type, Number(x.value)]),
    );
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - at;
  };
  // Twice, so a clock change between the two guesses settles.
  const first = wall - offset(wall);
  return new Date(wall - offset(first));
}

const USUAL_HOURS = [9, 12, 17, 20];

/** The hour that has done best for this account (8 to 22), that weekday
 *  counting double. Few posts: a usual hour. The minute is spread out, so
 *  accounts never all post on the dot. */
export function bestSlot(day: string, tz: string, cells: HourCell[], seed: string): { at: Date; hour: number; learned: boolean } {
  const dow = new Date(`${day}T12:00:00Z`).getUTCDay();
  const s = seedOf(`${seed}:${day}`);
  const good = (cells ?? []).filter((c) => c.h >= 8 && c.h <= 22 && c.n > 0 && Number.isFinite(c.r));
  let hour = USUAL_HOURS[s % USUAL_HOURS.length];
  const learned = good.reduce((n, c) => n + c.n, 0) >= 10;
  if (learned) {
    let best = -1;
    for (let h = 8; h <= 22; h++) {
      let sum = 4; // four imaginary average posts, so one lucky post can't win
      let n = 4;
      for (const c of good) {
        if (c.h !== h) continue;
        const w = c.d === dow ? 2 : 1;
        // A viral outlier counts as "three times as good", no more.
        sum += Math.min(c.r, 3) * c.n * w;
        n += c.n * w;
      }
      if (sum / n > best) {
        best = sum / n;
        hour = h;
      }
    }
  }
  return { at: zonedToUtc(day, hour, (s >>> 8) % 60, tz), hour, learned };
}

/* ----------------------------------------------------------------- post */

export interface PostNetwork { provider: string; limit: number; needs: 'none' | 'media'; kinds: ('image' | 'video')[] }

const NET = (provider: string, limit: number, needs: 'none' | 'media' = 'none', kinds: PostNetwork['kinds'] = ['image', 'video']): PostNetwork => ({ provider, limit, needs, kinds });

/** Where Zap drafts posts. Not here: X (paid API), networks that need more
 *  than a caption (YouTube and Pinterest), articles, and shared communities. */
export const POST_NETWORKS: Record<string, PostNetwork> = Object.fromEntries(
  [
    NET('facebook', 3000), NET('linkedin', 3000), NET('threads', 500), NET('bluesky', 300), NET('mastodon', 500),
    NET('telegram', 1024), NET('vk', 3000, 'none', ['image']), NET('instagram', 2200, 'media'), NET('tiktok', 2200, 'media'), NET('tiktok_business', 2200, 'media'),
  ].map((n) => [n.provider, n]),
);

export interface PostDraft {
  topic: string;
  reason: string;
  captions: Record<string, string>;
  media: number | null;
  notes: number[];
  dropped: Record<string, string>;
}

/** The AI's post, checked network by network. A caption that fails a check is
 *  dropped with the reason; the post fails when none is left. */
export function readPost(
  raw: unknown,
  ctx: { networks: PostNetwork[]; media: { kind: string }[]; noteCount: number; recent: string[]; known: string; bannedWords: string[] },
): { ok: true; post: PostDraft } | { ok: false; nothing: boolean; reason: string } {
  const bad = (reason: string, nothing = false) => ({ ok: false as const, nothing, reason });
  if (!raw || typeof raw !== 'object') return bad('The AI sent back nothing usable.');
  const r = raw as Record<string, unknown>;
  const reason = typeof r.reason === 'string' ? r.reason.trim().slice(0, 300) : '';
  if (r.action === 'nothing') return bad(reason || 'Nothing worth posting.', true);
  if (r.action !== 'post') return bad('The AI picked an action outside the menu.');
  const index = (v: unknown, n: number) => (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= n ? (v as number) - 1 : null);
  const media = index(r.media, ctx.media.length);
  const mediaKind = media === null ? null : ctx.media[media].kind;
  const given = r.captions && typeof r.captions === 'object' ? (r.captions as Record<string, unknown>) : {};
  const captions: Record<string, string> = {};
  const dropped: Record<string, string> = {};
  for (const n of ctx.networks) {
    const text = typeof given[n.provider] === 'string' ? stripDashes(given[n.provider] as string) : '';
    const banned = text ? bannedWordHit(text, ctx.bannedWords) : null;
    const why = !text
      ? 'No caption.'
      : n.needs === 'media' && !mediaKind
        ? 'Needs a photo or video.'
        : mediaKind && !(n.kinds as string[]).includes(mediaKind)
        ? `Can't post a ${mediaKind} there.`
        : text.length > n.limit
          ? `Over ${n.limit} characters.`
          : banned
            ? `Uses a banned word ("${banned}").`
            : factProblem(text, ctx.known, false) ??
              (ctx.recent.some((x) => sameText(x, text, 0.5)) ? 'Repeats a recent post.' : null);
    if (why) dropped[n.provider] = why;
    else captions[n.provider] = text;
  }
  if (!Object.keys(captions).length) return bad(Object.entries(dropped).map(([p, w]) => `${p}: ${w}`).join(' ').slice(0, 300) || 'No caption passed the checks.');
  const notes = (Array.isArray(r.notes) ? r.notes : []).map((v) => index(v, ctx.noteCount)).filter((v): v is number => v !== null);
  return {
    ok: true,
    post: {
      topic: typeof r.topic === 'string' ? stripDashes(r.topic).slice(0, 120) : '',
      reason: stripDashes(reason), captions, media, notes: [...new Set(notes)], dropped,
    },
  };
}

/** Days with something planned per week: the owner's goal, else five. */
export function postsPerWeek(goals: unknown): number {
  const n = Number((goals && typeof goals === 'object' ? (goals as Record<string, unknown>) : {}).posts_per_week);
  return Number.isFinite(n) && n >= 0 ? Math.min(7, Math.floor(n)) : 5;
}

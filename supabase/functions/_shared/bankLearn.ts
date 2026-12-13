// _shared/bankLearn.ts · the deterministic half of the content bank's weekly
// auto-learn (p213): which of the top posts deserve to become style examples.
//
// Why this is not in the SQL: the interesting rules are about *text* —
// near-duplicates (a repost is not a second winner), language balance (an
// account posting 80% Malay must not lose its English voice) and format
// balance (text only vs text + media). SQL ranks by engagement; this picks.
//
// No Deno APIs, so it runs under Node for tests:
//   node --test supabase/functions/_shared/bankLearn.test.ts

export interface LearnCandidate {
  post_target_id: string;
  post_id: string;
  provider: string;
  caption: string;
  remote_url: string | null;
  sent_at: string | null;
  likes: number;
  comments: number;
  shares: number;
  views: number | null;
  has_media: boolean;
}

export type Language = "ms" | "en" | "mixed" | "other";

/** The same engagement score content_bank_import_candidates uses, kept in
 *  lockstep so manual import and auto-learn never disagree about "best". */
export function scoreOf(c: Pick<LearnCandidate, "likes" | "comments" | "shares" | "views">): number {
  return (c.likes ?? 0) + 2 * (c.comments ?? 0) + 3 * (c.shares ?? 0) + (c.views ?? 0) / 100;
}

/** Lowercase, links and punctuation removed, whitespace collapsed. Used only
 *  for comparison, never shown. */
export function normalizeForCompare(s: string): string {
  return s
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[@#]\w+/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);
}

function tokens(s: string): Set<string> {
  return new Set(normalizeForCompare(s).split(" ").filter((w) => w.length >= 3));
}

/** Overlap of two posts' words, 0–1. */
export function jaccard(a: string, b: string): number {
  const A = tokens(a);
  const B = tokens(b);
  if (!A.size || !B.size) return 0;
  let hit = 0;
  for (const w of A) if (B.has(w)) hit++;
  return hit / (A.size + B.size - hit);
}

/**
 * True when a caption is the same post said again. Two posts sharing most of
 * their words are one lesson, not two, and paying two of five weekly slots
 * for it teaches the model to repeat itself.
 */
export function isNearDuplicate(a: string, b: string): boolean {
  const na = normalizeForCompare(a);
  const nb = normalizeForCompare(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const smaller = Math.min(tokens(a).size, tokens(b).size);
  if (smaller < 6) return na === nb;
  return jaccard(a, b) >= 0.62;
}

// Function words, not content words: they survive any topic and are what
// actually distinguishes a Malay caption from an English one. Indonesian
// shares most of the Malay list, which is fine — they are one bucket here.
const MS_WORDS = [
  "yang", "dan", "untuk", "tak", "tidak", "ini", "dengan", "kami", "anda", "boleh",
  "ada", "dari", "akan", "juga", "sangat", "lebih", "dah", "korang", "kita", "tu",
  "je", "bagi", "bila", "macam", "sini", "saya", "awak", "kalau", "memang", "kena",
];
const EN_WORDS = [
  "the", "and", "you", "this", "with", "for", "that", "your", "are", "have",
  "not", "from", "will", "just", "more", "our", "they", "what", "when", "how",
  "was", "were", "than", "then", "there", "about", "into", "can", "but", "all",
];

function countWords(s: string, words: string[]): number {
  const seen = tokens(s);
  let n = 0;
  for (const w of words) if (seen.has(w)) n++;
  return n;
}

/**
 * Which language a caption is mostly in. 'mixed' is a real answer for
 * bilingual accounts (Malay sentence, English product names) and is treated
 * as its own bucket when balancing the weekly picks.
 */
export function languageOf(s: string): Language {
  const ms = countWords(s, MS_WORDS);
  const en = countWords(s, EN_WORDS);
  if (ms === 0 && en === 0) return "other";
  if (ms >= 2 && en >= 2) {
    const ratio = Math.min(ms, en) / Math.max(ms, en);
    if (ratio >= 0.6) return "mixed";
  }
  return ms > en ? "ms" : "en";
}

export interface PickOptions {
  /** How many winners this run may add (plan and user cap applied already). */
  cap: number;
  /** Captions already in the folder, so a repost is not learned twice. */
  existing?: string[];
}

export interface PickResult {
  picks: LearnCandidate[];
  /** Candidates dropped because they repeated one already in the folder. */
  duplicates: number;
}

/** Alternate media and text-only so the folder teaches both formats. */
function byFormat(list: LearnCandidate[]): LearnCandidate[] {
  const withMedia = list.filter((c) => c.has_media);
  const textOnly = list.filter((c) => !c.has_media);
  const out: LearnCandidate[] = [];
  const first = (withMedia[0] ? scoreOf(withMedia[0]) : -1) >= (textOnly[0] ? scoreOf(textOnly[0]) : -1)
    ? withMedia
    : textOnly;
  const second = first === withMedia ? textOnly : withMedia;
  for (let i = 0; i < Math.max(first.length, second.length); i++) {
    if (first[i]) out.push(first[i]);
    if (second[i]) out.push(second[i]);
  }
  return out;
}

/**
 * Choose at most `cap` winners: highest score first, one language at a time
 * so no voice is crowded out, alternating formats inside each language, and
 * never two versions of the same post.
 */
export function pickLearned(candidates: LearnCandidate[], opts: PickOptions): PickResult {
  const cap = Math.max(0, Math.floor(opts.cap));
  if (!cap) return { picks: [], duplicates: 0 };

  const known = [...(opts.existing ?? [])];
  const clean: LearnCandidate[] = [];
  let duplicates = 0;
  for (const c of [...candidates].sort((a, b) => scoreOf(b) - scoreOf(a))) {
    if (!c.caption.trim()) continue;
    if (known.some((k) => isNearDuplicate(c.caption, k))) {
      duplicates++;
      continue;
    }
    known.push(c.caption);
    clean.push(c);
  }

  const buckets = new Map<Language, LearnCandidate[]>();
  for (const c of clean) {
    const lang = languageOf(c.caption);
    const list = buckets.get(lang) ?? [];
    list.push(c);
    buckets.set(lang, list);
  }

  // Bucket order = the language of the best post first, then by its best score.
  const order = [...buckets.entries()]
    .map(([lang, list]) => ({ lang, list: byFormat(list), best: scoreOf(list[0]) }))
    .sort((a, b) => b.best - a.best);

  const picks: LearnCandidate[] = [];
  for (let round = 0; picks.length < cap; round++) {
    let took = false;
    for (const b of order) {
      if (picks.length >= cap) break;
      const next = b.list[round];
      if (!next) continue;
      picks.push(next);
      took = true;
    }
    if (!took) break;
  }

  return { picks, duplicates };
}

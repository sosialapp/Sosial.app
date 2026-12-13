/**
 * Community search (p232): the words typed in the search bar, made safe for
 * a database ILIKE, and the pieces of a line to highlight.
 *
 * Pure: the web inbox, the app (src/utils/communitySearch, a copy) and the tests.
 */

export const SEARCH_MAX = 80;

/**
 * The typed words as one search term: SQL wildcards and the characters
 * PostgREST filters use to separate values are dropped, spaces squeezed.
 * Empty when nothing searchable is left.
 */
export function searchTerm(raw: string): string {
  return raw
    .replace(/[%_*\\"(),]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, SEARCH_MAX)
    .trim();
}

/** A PostgREST or= filter: any of the columns contains the term (a cleaned searchTerm). */
export function ilikeAny(columns: string[], term: string): string {
  return columns.map((c) => `${c}.ilike.*${term}*`).join(',');
}

/** Does the text contain the term, ignoring case? */
export function matches(text: string | null | undefined, term: string): boolean {
  return !!term && !!text && text.toLowerCase().includes(term.toLowerCase());
}

/** The text cut around each match of the term (any case), for highlighting. */
export function splitMatches(text: string, term: string): { text: string; hit: boolean }[] {
  if (!term || !text) return [{ text, hit: false }];
  const lower = text.toLowerCase();
  const t = term.toLowerCase();
  const out: { text: string; hit: boolean }[] = [];
  let at = 0;
  for (;;) {
    const i = lower.indexOf(t, at);
    if (i < 0) break;
    if (i > at) out.push({ text: text.slice(at, i), hit: false });
    out.push({ text: text.slice(i, i + t.length), hit: true });
    at = i + t.length;
  }
  if (at < text.length) out.push({ text: text.slice(at), hit: false });
  return out.length ? out : [{ text, hit: false }];
}

/**
 * A long line cut so the first match shows: a little before it, then the
 * rest. Short lines and lines without a match come back as they are.
 */
export function aroundMatch(text: string, term: string, before = 24): string {
  const i = term ? text.toLowerCase().indexOf(term.toLowerCase()) : -1;
  if (i <= before) return text;
  const start = text.lastIndexOf(' ', i - before) + 1 || i - before;
  return `…${text.slice(start)}`;
}

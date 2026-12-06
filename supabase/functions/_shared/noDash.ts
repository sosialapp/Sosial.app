/**
 * Sosial's content never uses the em dash (or the en dash as punctuation):
 * it reads as machine-written. Writers ask the model not to use it, and
 * these helpers remove any that slip through before anything is saved.
 *
 * - A dash between two numbers is a range: "3–5" becomes "3-5".
 * - Any other em or en dash becomes a comma ("，" after CJK text), and a
 *   dash that opens a string (an attribution like "— Name") is dropped.
 */
const CJK = /[　-〿぀-ヿ㐀-鿿가-힯＀-￯]$/;

export function noDash(s: string): string {
  if (!/[–—]/.test(s)) return s;
  return s
    .replace(/(\d)\s*[–—]\s*(\d)/g, "$1-$2")
    .replace(/^\s*[–—]+\s*/, "")
    .replace(/(\S?)\s*[–—]+\s*/g, (_m, prev: string) => (prev && CJK.test(prev) ? `${prev}，` : `${prev}, `))
    .replace(/,\s*([,.;:!?])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/,\s*$/, "")
    .trim();
}

/** noDash on every string inside parsed JSON (objects and arrays, any depth). */
export function noDashDeep<T>(v: T): T {
  if (typeof v === "string") return noDash(v) as T;
  if (Array.isArray(v)) return v.map((x) => noDashDeep(x)) as T;
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = noDashDeep(x);
    return out as T;
  }
  return v;
}

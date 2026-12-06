/**
 * Recent AI generations, kept on this device (localStorage) so a result is
 * never lost: the last 7 runs per kind, newest first, listed above "Try" in
 * the AI Generate panels. Mobile mirrors this in src/utils/aiHistory.ts.
 */

export type AiHistoryKind = 'post' | 'design';

export interface AiHistoryEntry<T> {
  id: string;
  at: number;
  prompt: string;
  data: T;
}

export const AI_HISTORY_MAX = 7;

const key = (kind: AiHistoryKind) => `sosial_ai_recent_${kind}_v1`;

export function loadAiHistory<T>(kind: AiHistoryKind): AiHistoryEntry<T>[] {
  try {
    const raw = typeof window === 'undefined' ? null : window.localStorage.getItem(key(kind));
    const list = raw ? (JSON.parse(raw) as AiHistoryEntry<T>[]) : [];
    return Array.isArray(list) ? list.filter((e) => e && typeof e.prompt === 'string').slice(0, AI_HISTORY_MAX) : [];
  } catch {
    return [];
  }
}

function write<T>(kind: AiHistoryKind, list: AiHistoryEntry<T>[]): AiHistoryEntry<T>[] {
  const next = list.slice(0, AI_HISTORY_MAX);
  try {
    window.localStorage.setItem(key(kind), JSON.stringify(next));
  } catch {
    /* storage full or private mode: keep it in memory for this visit */
  }
  return next;
}

export function addAiHistory<T>(kind: AiHistoryKind, prompt: string, data: T): AiHistoryEntry<T>[] {
  const entry: AiHistoryEntry<T> = {
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    at: Date.now(),
    prompt: prompt.trim(),
    data,
  };
  return write(kind, [entry, ...loadAiHistory<T>(kind)]);
}

export function removeAiHistory<T>(kind: AiHistoryKind, id: string): AiHistoryEntry<T>[] {
  return write(kind, loadAiHistory<T>(kind).filter((e) => e.id !== id));
}

/** "just now", "5 min ago", "3 h ago", "2 d ago" in the page language. */
export function agoLabel(at: number, locale?: string): string {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'short' });
  if (s < 60) return rtf.format(0, 'second');
  if (s < 3600) return rtf.format(-Math.round(s / 60), 'minute');
  if (s < 86400) return rtf.format(-Math.round(s / 3600), 'hour');
  return rtf.format(-Math.round(s / 86400), 'day');
}

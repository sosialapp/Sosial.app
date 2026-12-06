import { minQueueTime } from './queue';

/**
 * Pure helpers for the calendar's hour-slot board (week and day views).
 * The board draws one row per hour; posts sit in the hour they go out, and a
 * drag lands on the quarter hour under the pointer.
 */

export const HOURS = Array.from({ length: 24 }, (_, h) => h);

/** ISO instant for a day key (YYYY-MM-DD) and wall time, in local time. */
export function isoAt(key: string, h: number, m: number): string {
  const [y, mo, d] = key.split('-').map(Number);
  return new Date(y, mo - 1, d, h, m, 0, 0).toISOString();
}

/** Local start of a slot (day key + hour) in epoch ms. */
export function slotStart(key: string, hour: number): number {
  return new Date(isoAt(key, hour, 0)).getTime();
}

/** A slot is past once its hour has fully gone by. */
export function slotPast(key: string, hour: number, now: number = Date.now()): boolean {
  return slotStart(key, hour) + 3_600_000 <= now;
}

/** The quarter hour (0, 15, 30, 45) under a pointer `offset` px into a slot
 *  `height` px tall. Out-of-range offsets clamp to the first/last quarter. */
export function quarterAt(offset: number, height: number): 0 | 15 | 30 | 45 {
  if (!(height > 0) || !Number.isFinite(offset)) return 0;
  const q = Math.floor((offset / height) * 4);
  return ([0, 15, 30, 45] as const)[Math.min(3, Math.max(0, q))];
}

/**
 * The time a new post made from an empty slot should open at: the top of the
 * hour, or for the hour that is under way, the first five-minute mark the
 * queue still accepts. Null when the slot can no longer take a post.
 */
export function createAtFor(key: string, hour: number, now: number = Date.now()): string | null {
  const start = slotStart(key, hour);
  const end = start + 3_600_000;
  const earliest = minQueueTime(now);
  if (start >= earliest) return new Date(start).toISOString();
  const step = 5 * 60_000;
  const at = Math.ceil((earliest + 60_000) / step) * step;
  return at < end ? new Date(at).toISOString() : null;
}

/** Composer link that opens with the schedule time already set. */
export function composeHref(iso: string | null): string {
  return iso ? `/post?at=${encodeURIComponent(iso)}` : '/post';
}

/** Read a `?at=` value back: a valid future-ish ISO instant, or null. */
export function parseComposeAt(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const t = new Date(raw).getTime();
  if (Number.isNaN(t)) return null;
  return new Date(t).toISOString();
}

/** Group items by the local hour of their ISO time (items without one drop). */
export function byHour<T>(items: T[], at: (item: T) => string | null): Map<number, T[]> {
  const out = new Map<number, T[]>();
  for (const it of items) {
    const iso = at(it);
    if (!iso) continue;
    const h = new Date(iso).getHours();
    const arr = out.get(h) ?? [];
    arr.push(it);
    out.set(h, arr);
  }
  return out;
}

/** "9 AM" / "21:00" style hour label for the time rail, in the reader's locale. */
export function hourLabel(hour: number, locale: string): string {
  try {
    return new Date(2024, 0, 1, hour).toLocaleTimeString(locale, { hour: 'numeric' });
  } catch {
    return `${String(hour).padStart(2, '0')}:00`;
  }
}

/** Fraction (0–1) of the current hour that has passed, for the now line. */
export function hourProgress(now: Date = new Date()): number {
  return (now.getMinutes() * 60 + now.getSeconds()) / 3600;
}

import { expect, it, vi } from 'vitest';

const info = vi.hoisted(() => vi.fn());
vi.mock('./logger', () => ({ info, debug: vi.fn(), warn: vi.fn() }));
import { notePeak } from './usage';

const head = (pct: number) => ({ get: (k: string) => (k === 'x-app-usage' ? JSON.stringify({ call_count: pct }) : null) });

it('reports the highest Meta usage once an hour', () => {
  const t = Date.now() + 2 * 60 * 60_000;
  expect(notePeak(head(12), t)).toBe(12);
  expect(notePeak(head(40), t + 60_000)).toBeNull();
  expect(notePeak(head(20), t + 61 * 60_000)).toBe(40);
  expect(info).toHaveBeenCalledTimes(2);
});

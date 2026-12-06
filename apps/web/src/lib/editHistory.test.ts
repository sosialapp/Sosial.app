import { describe, expect, it } from 'vitest';
import { EditHistory } from './editHistory';

/** A value the history changes, like a draft field, and a clock to control merging. */
function setup() {
  let t = 0;
  const log: string[] = [];
  const h = new EditHistory(3, 1000, () => t);
  const set = (label: string, from: string, to: string, key?: string) => {
    log.push(to);
    h.push({ label, key, undo: async () => void log.push(from), redo: async () => void log.push(to) });
  };
  return { h, log, set, tick: (ms: number) => (t += ms) };
}

describe('edit history', () => {
  it('undoes and redoes in order', async () => {
    const { h, log, set } = setup();
    set('A', 'a0', 'a1');
    set('B', 'b0', 'b1');
    expect(h.undoLabel).toBe('B');
    await h.undo();
    await h.undo();
    expect(log.slice(-2)).toEqual(['b0', 'a0']);
    expect(h.canUndo).toBe(false);
    expect(h.redoLabel).toBe('A');
    await h.redo();
    expect(log.at(-1)).toBe('a1');
    expect(await h.undo()).toBe(true);
    expect(await h.undo()).toBe(false);
  });

  it('merges quick changes to the same field into one step', async () => {
    const { h, log, set, tick } = setup();
    set('Edit title', 'T', 'Ta', 'title');
    tick(300);
    set('Edit title', 'Ta', 'Tab', 'title');
    tick(300);
    set('Edit title', 'Tab', 'Tabs', 'title');
    await h.undo();
    // Straight back to before the first keystroke…
    expect(log.at(-1)).toBe('T');
    expect(h.canUndo).toBe(false);
    // …and forward to after the last.
    await h.redo();
    expect(log.at(-1)).toBe('Tabs');
  });

  it('starts a new step after a pause, or for another field', async () => {
    const { h, set, tick } = setup();
    set('Edit title', 'a', 'b', 'title');
    tick(2000);
    set('Edit title', 'b', 'c', 'title');
    set('Edit url', 'x', 'y', 'url');
    await h.undo();
    await h.undo();
    expect(h.canUndo).toBe(true);
  });

  it('a new change clears redo, and redone steps are never merged into', async () => {
    const { h, log, set } = setup();
    set('Edit', 'a', 'b', 'k');
    await h.undo();
    await h.redo();
    set('Edit', 'b', 'c', 'k');
    await h.undo();
    expect(log.at(-1)).toBe('b');
    set('Other', 'p', 'q');
    expect(h.canRedo).toBe(false);
  });

  it('keeps only the newest steps', async () => {
    const { h, set } = setup();
    for (const s of ['1', '2', '3', '4']) set(s, `${s}-`, s);
    let n = 0;
    while (await h.undo()) n++;
    expect(n).toBe(3);
  });

  it('keeps a step that failed, so it can be tried again', async () => {
    const h = new EditHistory();
    let fail = true;
    h.push({ label: 'X', undo: async () => { if (fail) throw new Error('offline'); }, redo: async () => {} });
    await expect(h.undo()).rejects.toThrow('offline');
    expect(h.canUndo).toBe(true);
    fail = false;
    expect(await h.undo()).toBe(true);
    expect(h.canRedo).toBe(true);
  });

  it('runs steps one at a time, in order', async () => {
    const h = new EditHistory();
    const order: string[] = [];
    const slow = (s: string, ms: number) => async () => {
      await new Promise((r) => setTimeout(r, ms));
      order.push(s);
    };
    h.push({ label: '1', undo: slow('undo 1', 1), redo: async () => {} });
    h.push({ label: '2', undo: slow('undo 2', 20), redo: async () => {} });
    await Promise.all([h.undo(), h.undo()]);
    expect(order).toEqual(['undo 2', 'undo 1']);
  });
});

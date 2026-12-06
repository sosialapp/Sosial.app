/**
 * Undo / redo for the link page editor (Sosial Pages phase 1, slice 4).
 *
 * Every change in the editor is saved to the draft as it's made, so a history
 * entry isn't a snapshot: it's the pair of saves that move the draft back and
 * forward. Rapid changes to the same thing (typing in one field, dragging one
 * slider) share a `key` and merge into one step, keeping the oldest undo and
 * the newest redo.
 *
 * Steps run one at a time, in order; a failed step stays where it was, so
 * the user can try again. Pure (no React): the editor holds one instance.
 */

export interface HistoryStep {
  /** What the step did, for the Undo / Redo buttons' titles ("Edit Shop"). */
  label: string;
  /** Steps with the same key within `mergeMs` of each other merge. */
  key?: string;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
}

interface Entry extends HistoryStep {
  at: number;
}

export class EditHistory {
  private past: Entry[] = [];
  private future: Entry[] = [];
  private running: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly limit = 100,
    private readonly mergeMs = 1200,
    private readonly now: () => number = () => Date.now(),
    /** Called whenever what can be undone or redone changes. */
    private readonly onChange: () => void = () => {},
  ) {}

  /** Record a change that has already been made. Clears the redo list. */
  push(step: HistoryStep): void {
    const at = this.now();
    const last = this.past[this.past.length - 1];
    if (last && step.key && last.key === step.key && at - last.at <= this.mergeMs) {
      // Same field, still typing: one step from before the first change to after the latest.
      this.past[this.past.length - 1] = { ...last, label: step.label, redo: step.redo, at };
    } else {
      this.past.push({ ...step, at });
      if (this.past.length > this.limit) this.past.shift();
    }
    this.future = [];
    this.onChange();
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  /** The label of the step Undo would reverse. */
  get undoLabel(): string | null {
    return this.past[this.past.length - 1]?.label ?? null;
  }

  get redoLabel(): string | null {
    return this.future[this.future.length - 1]?.label ?? null;
  }

  /** Reverse the latest step. Resolves false when there was nothing to undo. */
  undo(): Promise<boolean> {
    return this.queue(async () => {
      const step = this.past.pop();
      if (!step) return false;
      this.onChange();
      try {
        await step.undo();
      } catch (e) {
        this.past.push(step);
        this.onChange();
        throw e;
      }
      // A redone step is never merged into by the next edit.
      this.future.push({ ...step, key: undefined });
      this.onChange();
      return true;
    });
  }

  /** Redo the latest undone step. */
  redo(): Promise<boolean> {
    return this.queue(async () => {
      const step = this.future.pop();
      if (!step) return false;
      this.onChange();
      try {
        await step.redo();
      } catch (e) {
        this.future.push(step);
        this.onChange();
        throw e;
      }
      this.past.push({ ...step, key: undefined, at: this.now() });
      this.onChange();
      return true;
    });
  }

  /** Forget everything (another page was opened, or the draft was replaced). */
  clear(): void {
    this.past = [];
    this.future = [];
    this.onChange();
  }

  /** One step at a time: pressing Undo twice quickly undoes two steps, in order. */
  private queue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.running.then(fn, fn);
    this.running = next.catch(() => {});
    return next;
  }
}

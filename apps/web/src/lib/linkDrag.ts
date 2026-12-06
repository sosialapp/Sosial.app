/**
 * The arithmetic behind dragging a link-page row: which slot the pointer is
 * over, and how far every other row slides to open that slot.
 *
 * Rows are measured once, at pick-up, and never move in the DOM until the drop.
 * That is deliberate: measuring live rects while rows slide made the old drag
 * feed its own movement back into the hit test, reordering on every pointer
 * move (and re-rendering the whole editor with it).
 */

export type DragLines = {
  /** Index of the row being dragged. */
  from: number;
  /** Viewport top of every row, measured at pick-up. */
  tops: number[];
  /** Viewport height of every row, measured at pick-up. */
  heights: number[];
};

/**
 * Insertion index in the list *without* the dragged row, for a pointer at `y`.
 * Walks the rows that stay put and stops at the first midpoint below the
 * finger, so it changes at most once per row crossed.
 */
export function dropIndex(y: number, { from, tops, heights }: DragLines): number {
  let k = 0;
  for (let i = 0; i < tops.length; i++) {
    if (i === from) continue;
    if (y < tops[i] + heights[i] / 2) break;
    k += 1;
  }
  return k;
}

/**
 * How far row `i` slides to show the gap at `drop`: the dragged row travels to
 * the slot, the rows it passes make room. Zero for rows that do not move.
 */
export function rowShift(i: number, from: number, drop: number, step: number): number {
  if (i === from) return (drop - from) * step;
  if (drop > from && i > from && i <= drop) return -step;
  if (drop < from && i >= drop && i < from) return step;
  return 0;
}

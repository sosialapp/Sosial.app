import { describe, expect, it } from 'vitest';
import { dropIndex, rowShift } from './linkDrag';

/** Three 56px rows, 8px apart: tops 0, 64, 128, midpoints 28, 92, 156. */
const lines = { tops: [0, 64, 128], heights: [56, 56, 56] };

describe('link page drag', () => {
  it('picks the slot the finger is over, skipping the row in the air', () => {
    // Dragging the middle row: above the first midpoint, between the first and
    // last, and below the last.
    expect(dropIndex(10, { ...lines, from: 1 })).toBe(0);
    expect(dropIndex(40, { ...lines, from: 1 })).toBe(1);
    expect(dropIndex(100, { ...lines, from: 1 })).toBe(1);
    expect(dropIndex(200, { ...lines, from: 1 })).toBe(2);
  });

  it('does not move the slot while the finger is inside one row', () => {
    const first = dropIndex(30, { ...lines, from: 0 });
    for (let y = 30; y < 60; y += 5) expect(dropIndex(y, { ...lines, from: 0 })).toBe(first);
  });

  it('slides the rows a downward drag passes, and the row itself, once each', () => {
    // Row 0 to slot 2: it travels two steps, rows 1 and 2 move up one.
    expect([0, 1, 2].map((i) => rowShift(i, 0, 2, 64))).toEqual([128, -64, -64]);
  });

  it('slides the rows an upward drag passes, the other way', () => {
    // Row 2 to slot 0: it travels two steps up, rows 0 and 1 move down one.
    expect([0, 1, 2].map((i) => rowShift(i, 2, 0, 64))).toEqual([64, 64, -128]);
  });

  it('leaves everything in place when the row lands where it started', () => {
    expect([0, 1, 2].map((i) => rowShift(i, 1, 1, 64))).toEqual([0, 0, 0]);
    expect(rowShift(3, 0, 1, 64)).toBe(0);
  });
});

import { describe, expect, it } from 'vitest';
import { buildHeatGrid, gradeFor, hourLabel, HEAT_HOURS, type HeatCell } from './postingInsights';

const cell = (c: string | null, d: number, h: number, a: number, n = 1): HeatCell => ({ c, d, h, a, n });

describe('buildHeatGrid', () => {
  it('lays out Monday first, 7a to 11p, grey where nothing was posted', () => {
    const g = buildHeatGrid([cell(null, 1, 9, 100)], null);
    expect(g.rows.map((r) => r.label)).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    expect(g.rows[0].cells).toHaveLength(HEAT_HOURS.length);
    expect(g.rows[0].cells[2]).toMatchObject({ h: 9, level: 5, best: true });
    expect(g.rows[1].cells[0].level).toBe(0);
    expect(g.best).toMatchObject({ d: 1, h: 9, avg: 100 });
  });

  it('scales levels against the strongest cell and rings only one', () => {
    const g = buildHeatGrid([cell(null, 3, 20, 400), cell(null, 3, 21, 80), cell(null, 0, 9, 400, 3)], null);
    const wed20 = g.rows[2].cells.find((c) => c.h === 20)!;
    const wed21 = g.rows[2].cells.find((c) => c.h === 21)!;
    expect(wed20.level).toBe(5);
    expect(wed21.level).toBe(1);
    // Tie on average: the cell with more posts takes the ring.
    expect(g.rows.flatMap((r) => r.cells).filter((c) => c.best)).toHaveLength(1);
    expect(g.best).toMatchObject({ d: 0, h: 9 });
  });

  it('filters to one channel and ignores hours outside the grid', () => {
    const cells = [cell('a', 2, 10, 50), cell('b', 2, 10, 900), cell(null, 2, 10, 475), cell('a', 2, 3, 999)];
    const a = buildHeatGrid(cells, 'a');
    expect(a.best).toMatchObject({ d: 2, h: 10, avg: 50 });
    expect(buildHeatGrid(cells, 'zzz').hasData).toBe(false);
  });
});

describe('gradeFor', () => {
  it('maps the percentile once there is a crowd', () => {
    const g = (percentile: number) => gradeFor({ percentile, population: 50, activeDays30: 0 });
    expect([g(0), g(29), g(30), g(59), g(60), g(79), g(80), g(94), g(95), g(100)]).toEqual(['C', 'C', 'B', 'B', 'A', 'A', 'S', 'S', 'S+', 'S+']);
  });
  it('falls back to active days when few workspaces exist', () => {
    expect(gradeFor({ percentile: 90, population: 2, activeDays30: 3 })).toBe('C');
    expect(gradeFor({ percentile: 90, population: 2, activeDays30: 21 })).toBe('S');
  });
});

describe('hourLabel', () => {
  it('writes 7a, 12p, 11p', () => {
    expect([7, 12, 13, 23].map(hourLabel)).toEqual(['7a', '12p', '1p', '11p']);
  });
});

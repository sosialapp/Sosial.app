import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const { SINGLE_PUT_MAX, partSizeFor } = await import('./directUpload');

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

describe('direct uploads', () => {
  it('keeps one PUT under the 5 GiB storage ceiling', () => {
    expect(SINGLE_PUT_MAX).toBeLessThan(5 * GiB - 5 * MiB);
    expect(SINGLE_PUT_MAX).toBeGreaterThan(4.9 * GiB);
  });

  it('splits a 10 GB video into whole-MiB parts, at most 1000 of them', () => {
    const bytes = 10 * GiB;
    const size = partSizeFor(bytes);
    expect(size % MiB).toBe(0);
    expect(size).toBeGreaterThanOrEqual(64 * MiB);
    expect(Math.ceil(bytes / size)).toBeLessThanOrEqual(1000);
  });
});

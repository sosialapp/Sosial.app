import { describe, expect, it } from 'vitest';
import { DAY, HOUR, MINUTE, recheckDue, statsDue, statsEvery, threadNeedsRead, type ThreadState } from './cadence';

const NOW = Date.parse('2026-11-02T12:00:00Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();

describe('statsEvery', () => {
  it('reads young posts on every tick, then daily, weekly, then stops', () => {
    expect(statsEvery(1 * HOUR)).toBe(0);
    expect(statsEvery(47 * HOUR)).toBe(0);
    expect(statsEvery(3 * DAY)).toBe(DAY);
    expect(statsEvery(10 * DAY)).toBe(7 * DAY);
    expect(statsEvery(31 * DAY)).toBeNull();
  });
});

describe('statsDue', () => {
  it('always reads a post under 48 hours old', () => {
    expect(statsDue(ago(5 * HOUR), ago(10 * MINUTE), NOW)).toBe(true);
  });

  it('reads a never-fetched post younger than 30 days', () => {
    expect(statsDue(ago(20 * DAY), null, NOW)).toBe(true);
  });

  it('reads a 3-day-old post once a day, with slack for early ticks', () => {
    expect(statsDue(ago(3 * DAY), ago(6 * HOUR), NOW)).toBe(false);
    expect(statsDue(ago(3 * DAY), ago(DAY - 10 * MINUTE), NOW)).toBe(true);
  });

  it('reads a 2-week-old post weekly', () => {
    expect(statsDue(ago(14 * DAY), ago(3 * DAY), NOW)).toBe(false);
    expect(statsDue(ago(14 * DAY), ago(7 * DAY), NOW)).toBe(true);
  });

  it('never reads a post older than 30 days', () => {
    expect(statsDue(ago(31 * DAY), null, NOW)).toBe(false);
    expect(statsDue(ago(90 * DAY), ago(60 * DAY), NOW)).toBe(false);
  });

  it('treats an unknown sent time as a daily post, not an every-tick one', () => {
    expect(statsDue(null, ago(2 * HOUR), NOW)).toBe(false);
    expect(statsDue(null, ago(DAY), NOW)).toBe(true);
    expect(statsDue(null, null, NOW)).toBe(true);
  });
});

describe('threadNeedsRead', () => {
  const base: ThreadState = {
    count: 3,
    storedCount: 3,
    syncedAt: ago(10 * MINUTE),
    postedAt: ago(1 * HOUR),
    countCoversReplies: true,
  };

  it('reads on Refresh what the count cannot vouch for, not more than every 2 minutes', () => {
    // Threads, Bluesky, Mastodon, LinkedIn: no count, read 10 minutes ago on a post an hour old.
    const blind: ThreadState = { ...base, count: null, countCoversReplies: false };
    expect(threadNeedsRead(blind, NOW)).toBe(false); // the cadence would wait 30 minutes
    expect(threadNeedsRead({ ...blind, onDemand: true }, NOW)).toBe(true);
    expect(threadNeedsRead({ ...blind, onDemand: true, syncedAt: ago(1 * MINUTE) }, NOW)).toBe(false);
    // Even an old post, which the cadence would leave for a day or for good.
    expect(threadNeedsRead({ ...blind, onDemand: true, postedAt: ago(60 * DAY) }, NOW)).toBe(true);
    // A count that covers replies still decides: unchanged means unchanged.
    expect(threadNeedsRead({ ...base, onDemand: true }, NOW)).toBe(false);
    // A known zero count stays skipped.
    expect(threadNeedsRead({ ...blind, count: 0, storedCount: 0, onDemand: true }, NOW)).toBe(false);
  });

  it('skips an unchanged thread when the count covers replies', () => {
    expect(threadNeedsRead(base, NOW)).toBe(false);
    expect(threadNeedsRead({ ...base, syncedAt: ago(20 * DAY) }, NOW)).toBe(false);
  });

  it('reads when the count moves, up or down', () => {
    expect(threadNeedsRead({ ...base, count: 4 }, NOW)).toBe(true);
    expect(threadNeedsRead({ ...base, count: 2 }, NOW)).toBe(true);
  });

  it('reads a thread never read before only when it may have comments', () => {
    expect(threadNeedsRead({ ...base, storedCount: null, syncedAt: null }, NOW)).toBe(true);
    expect(threadNeedsRead({ ...base, count: 0, storedCount: null, syncedAt: null }, NOW)).toBe(false);
    expect(threadNeedsRead({ ...base, count: null, storedCount: null, syncedAt: null }, NOW)).toBe(true);
  });

  it('skips posts with no comments', () => {
    expect(threadNeedsRead({ ...base, count: 0, storedCount: 0, syncedAt: ago(5 * DAY) }, NOW)).toBe(false);
  });

  it('falls back to an age-based cadence without a reliable count', () => {
    const loose = { ...base, countCoversReplies: false };
    // young post: every 30 minutes
    expect(threadNeedsRead({ ...loose, syncedAt: ago(10 * MINUTE) }, NOW)).toBe(false);
    expect(threadNeedsRead({ ...loose, syncedAt: ago(30 * MINUTE) }, NOW)).toBe(true);
    // 3 days old: every 6 hours
    expect(threadNeedsRead({ ...loose, postedAt: ago(3 * DAY), syncedAt: ago(2 * HOUR) }, NOW)).toBe(false);
    expect(threadNeedsRead({ ...loose, postedAt: ago(3 * DAY), syncedAt: ago(6 * HOUR) }, NOW)).toBe(true);
    // older than 30 days: only when the count moves
    expect(threadNeedsRead({ ...loose, postedAt: ago(40 * DAY), syncedAt: ago(10 * DAY) }, NOW)).toBe(false);
    expect(threadNeedsRead({ ...loose, postedAt: ago(40 * DAY), count: 5 }, NOW)).toBe(true);
  });

  it('reads a post the list did not cover on the age cadence', () => {
    const unseen = { ...base, count: null, storedCount: 2, postedAt: ago(10 * DAY) };
    expect(threadNeedsRead({ ...unseen, syncedAt: ago(2 * HOUR) }, NOW)).toBe(false);
    expect(threadNeedsRead({ ...unseen, syncedAt: ago(DAY) }, NOW)).toBe(true);
  });
});

describe('recheckDue', () => {
  const post = (id: string, age: number, read: number | null) => ({ id, postedAt: ago(age), syncedAt: read === null ? null : ago(read) });

  it('takes the 3 newest posts, whatever order they arrive in', () => {
    const posts = [post('d', 4 * HOUR, null), post('a', HOUR, null), post('c', 3 * HOUR, null), post('b', 2 * HOUR, null)];
    expect(recheckDue(posts, NOW)).toEqual(['a', 'b', 'c']);
  });

  it('waits 15 minutes between reads and never swaps in a fourth post', () => {
    const posts = [post('a', HOUR, 5 * MINUTE), post('b', 2 * HOUR, 10 * MINUTE), post('c', 3 * HOUR, 15 * MINUTE), post('d', 4 * HOUR, null)];
    expect(recheckDue(posts, NOW)).toEqual(['c']);
  });

  it('leaves posts of 2 days and older, and undated ones, alone', () => {
    expect(recheckDue([post('old', 2 * DAY, null), { id: 'x', postedAt: null, syncedAt: null }], NOW)).toEqual([]);
  });

  it('stays within 288 reads a day for one account', () => {
    const last = new Map<string, string>();
    let reads = 0;
    for (let t = NOW; t < NOW + DAY; t += 5 * MINUTE) {
      const posts = ['a', 'b', 'c', 'd'].map((id) => ({ id, postedAt: ago(0), syncedAt: last.get(id) ?? null }));
      for (const id of recheckDue(posts, t)) { last.set(id, new Date(t).toISOString()); reads++; }
    }
    expect(reads).toBe(288);
  });
});

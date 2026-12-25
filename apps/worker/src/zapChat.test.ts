import { describe, expect, it } from 'vitest';
import { chatPostDays } from './zapChat';

describe('chatPostDays', () => {
  const now = new Date('2026-12-18T17:00:00Z'); // 19 Dec in Kuala Lumpur
  it('starts tomorrow in the workspace timezone, one a day', () => {
    expect(chatPostDays(null, 'Asia/Kuala_Lumpur', 3, now)).toEqual(['2026-12-20', '2026-12-21', '2026-12-22']);
  });
  it('uses a future start day, never a past one, and caps at 3', () => {
    expect(chatPostDays('2026-12-24', 'Asia/Kuala_Lumpur', 9, now)).toEqual(['2026-12-24', '2026-12-25', '2026-12-26']);
    expect(chatPostDays('2026-12-01', 'UTC', 1, now)).toEqual(['2026-12-19']);
  });
});

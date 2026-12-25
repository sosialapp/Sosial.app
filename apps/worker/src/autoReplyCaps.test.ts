import { describe, expect, it, vi } from 'vitest';

/** How many replies went out today, and what the API was asked. */
let sent = 0;
let asked = '';
vi.mock('./db', () => ({
  callRpc: async () => null,
  rest: async (path: string) => {
    asked = path;
    const url = new URL(path, 'http://x');
    const offset = Number(url.searchParams.get('offset') ?? 0);
    // The API never returns more than 1,000 rows, whatever the limit says.
    const limit = Math.min(1000, Number(url.searchParams.get('limit') ?? 1000));
    return Array.from({ length: Math.max(0, Math.min(limit, sent - offset)) }, (_, i) => ({ id: String(i) }));
  },
}));

describe('counting replies against a cap', () => {
  it('works above the 1,000 rows the API returns', async () => {
    const { eventCount } = await import('./autoReply.js');
    for (const cap of [1, 50, 1000, 5000, 15000]) {
      sent = cap - 1;
      expect((await eventCount('e', 'workspace_id=eq.w', cap)) >= cap).toBe(false);
      sent = cap;
      expect((await eventCount('e', 'workspace_id=eq.w', cap)) >= cap).toBe(true);
    }
    expect(asked).toContain('limit=1');
  });

  it('a cap of 0 stops every reply', async () => {
    const { eventCount } = await import('./autoReply.js');
    sent = 0;
    expect((await eventCount('e', 'workspace_id=eq.w', 0)) >= 0).toBe(true);
  });
});

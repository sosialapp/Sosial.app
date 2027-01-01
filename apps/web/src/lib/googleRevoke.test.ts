import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cancelAtGoogle, googleLoginsToCancel } from './googleRevoke';

interface Row { id: string; provider: string; external_id: string; status: string; token: string | null }
let rows: Row[];

/** Just enough of the Supabase client: filters on connected_channels, and the vault. */
const admin = {
  from: () => {
    let out = rows;
    const q: Record<string, unknown> = {};
    q.select = () => q;
    q.limit = (n: number) => { out = out.slice(0, n); return q; };
    q.eq = (c: keyof Row, v: string) => { out = out.filter((r) => r[c] === v); return q; };
    q.neq = (c: keyof Row, v: string) => { out = out.filter((r) => r[c] !== v); return q; };
    q.in = (c: keyof Row, v: string[]) => { out = out.filter((r) => v.includes(String(r[c]))); return q; };
    q.then = (res: (x: unknown) => unknown) =>
      res({ data: out.map((r) => ({ ...r, channel_tokens: r.token ? { access_token_secret_id: null, refresh_token_secret_id: r.token } : null })), error: null });
    return q;
  },
  rpc: async (_: string, a: { secret_id: string }) => ({ data: `token-${a.secret_id}`, error: null }),
};
const told = () => vi.mocked(fetch).mock.calls.map((c) => new URLSearchParams(String((c[1] as RequestInit).body)).get('token'));
const disconnect = async (...ids: string[]) => {
  const cancel = await googleLoginsToCancel(admin, ids);
  for (const r of rows) if (ids.includes(r.id)) Object.assign(r, { status: 'revoked', token: null });
  await cancel();
};

describe('cancelling YouTube at Google', () => {
  beforeEach(() => {
    rows = [
      { id: 'a', provider: 'youtube', external_id: 'UC1', status: 'connected', token: 'a' },
      { id: 'b', provider: 'youtube', external_id: 'UC1', status: 'inactive', token: 'b' },
      { id: 'c', provider: 'youtube', external_id: 'UC2', status: 'connected', token: 'c' },
      { id: 'd', provider: 'tiktok', external_id: 'T', status: 'connected', token: 'd' },
    ];
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('tells Google about the disconnected channel only', async () => {
    await disconnect('c');
    expect(told()).toEqual(['token-c']);
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe('https://oauth2.googleapis.com/revoke');
  });

  it('waits while another workspace still uses the channel, then tells Google', async () => {
    await disconnect('a');
    expect(told()).toEqual([]);
    await disconnect('b');
    expect(told()).toEqual(['token-b']);
  });

  it('does nothing before the disconnect, and nothing for other networks', async () => {
    await googleLoginsToCancel(admin, ['c']);
    await disconnect('d');
    expect(told()).toEqual([]);
  });

  it('counts an unknown login as cancelled, tries twice when Google fails', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response('{}', { status: 400 }));
    expect(await cancelAtGoogle('x')).toBe(true);
    vi.mocked(fetch).mockClear().mockRejectedValue(new Error('down'));
    expect(await cancelAtGoogle('x')).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(2);
    await disconnect('c'); // must not throw
  });

  it('is the same file as the one the server functions use', () => {
    const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(read('./googleRevoke.ts')).toBe(read('../../../../supabase/functions/_shared/googleRevoke.ts'));
  });
});

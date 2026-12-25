import { beforeEach, describe, expect, it, vi } from 'vitest';

const cookie = vi.hoisted(() => ({ client: { from: 'cookies' } }));
vi.mock('server-only', () => ({}));
vi.mock('./server', () => ({ createClient: async () => cookie.client }));

import { createClientFor } from './request';

const req = (authorization?: string) => new Request('https://social.example.com/api/x', { headers: authorization ? { authorization } : {} });

describe('createClientFor', () => {
  let seen: { path: string; auth: string | null }[] = [];
  beforeEach(() => {
    seen = [];
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://db.example');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon');
    vi.stubGlobal('fetch', async (u: string | URL | Request, init?: RequestInit) => {
      seen.push({ path: new URL(String(u)).pathname, auth: new Headers(init?.headers).get('authorization') });
      return seen.at(-1)!.auth === 'Bearer good' ? Response.json({ id: 'u1', email: 'a@b.c' }) : Response.json({ msg: 'bad token' }, { status: 401 });
    });
  });

  it('uses the browser\'s cookies without a token', async () => {
    expect(await createClientFor(req())).toBe(cookie.client);
    expect(await createClientFor(req('Basic abc'))).toBe(cookie.client);
  });
  it('checks the phone\'s token with the server and reads as that person', async () => {
    const sb = await createClientFor(req('Bearer good'));
    expect((await sb.auth.getUser()).data.user?.id).toBe('u1');
    await sb.from('connected_channels').select('id');
    expect(seen.map((s) => s.auth)).toEqual(['Bearer good', 'Bearer good']);
    expect(seen[1].path).toBe('/rest/v1/connected_channels');
  });
  it('is nobody with a bad token', async () => {
    const sb = await createClientFor(req('Bearer bad'));
    expect((await sb.auth.getUser()).data.user).toBeNull();
  });
});

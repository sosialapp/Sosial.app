import { afterEach, expect, it, vi } from 'vitest';

vi.mock('./db', () => ({ readSecret: async () => '1:own-token', rest: async () => [] }));

import { syncWorkspaceAvatars } from './avatars';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  vi.unstubAllEnvs();
});

function setup(photo: () => Response | Promise<Response>) {
  vi.stubEnv('WORKER_SUPABASE_URL', 'http://internal:8000');
  vi.stubEnv('WORKER_PUBLIC_SUPABASE_URL', 'https://db.example.com');
  vi.stubEnv('WORKER_SERVICE_ROLE_KEY', 'k');
  const row = {
    id: 'c1', workspace_id: 'w1', provider: 'telegram', external_id: '-1001', instance_url: null,
    metadata: { username: 'news' }, channel_tokens: { access_token_secret_id: 's', refresh_token_secret_id: null, expires_at: null },
  };
  const uploads: string[] = [];
  const patches: any[] = [];
  globalThis.fetch = vi.fn(async (url: any, init: any) => {
    const u = String(url);
    if (u.includes('/file/bot')) return photo();
    if (u.endsWith('/getChat')) return Response.json({ ok: true, result: { photo: { small_file_id: 'f' } } });
    if (u.endsWith('/getFile')) return Response.json({ ok: true, result: { file_path: 'photos/a.jpg', file_unique_id: 'AQ/x1' } });
    if (u.includes('/storage/')) { uploads.push(u); return Response.json({}); }
    if (init?.method === 'PATCH') { patches.push(JSON.parse(init.body)); return new Response(null, { status: 204 }); }
    return Response.json([row]);
  }) as typeof fetch;
  return { uploads, patches };
}

it('saves a copy of a Telegram photo and never the link with the bot token', async () => {
  const t = setup(() => new Response('jpg'));
  expect(await syncWorkspaceAvatars('w1')).toMatchObject({ saved: 1, failed: [] });
  expect(t.uploads).toEqual(['http://internal:8000/storage/v1/object/channel-avatars/c1.jpg']);
  expect(t.patches[0].metadata).toEqual({
    username: 'news', avatar: 'https://db.example.com/storage/v1/object/public/channel-avatars/c1.jpg?v=AQx1',
  });
  expect(JSON.stringify(t)).not.toContain('own-token');
});

it('keeps the token out of the logs when the photo cannot be fetched', async () => {
  const out: string[] = [];
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation((...a) => void out.push(a.join(' ')));
  const t = setup(() => Promise.reject(new Error('failed https://api.telegram.org/file/bot1:own-token/a.jpg')));
  expect((await syncWorkspaceAvatars('w1')).failed).toEqual(['telegram']);
  expect(t.patches).toEqual([]);
  expect(out.join('\n')).not.toContain('own-token');
});

it('looks at one account only when asked to', async () => {
  setup(() => new Response('jpg'));
  await syncWorkspaceAvatars('w1', false, 'c1');
  await syncWorkspaceAvatars('w1');
  const lists = vi.mocked(globalThis.fetch).mock.calls.map((c) => String(c[0])).filter((u) => u.includes('/connected_channels?status='));
  expect(lists.map((u) => u.includes('&id=eq.c1&'))).toEqual([true, false]);
});

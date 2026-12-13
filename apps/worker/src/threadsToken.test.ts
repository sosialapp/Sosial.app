import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Vault + PostgREST are faked: secrets by id, one token row per channel.
const secrets = new Map<string, string>();
let row: { access_token_secret_id: string | null; refresh_token_secret_id: string | null; expires_at: string | null } | null = null;
const patches: string[] = [];

vi.mock('sharp', () => ({ default: () => ({}) }));
vi.mock('./storage', () => ({ r2PutObject: vi.fn(), r2Remove: vi.fn() }));
vi.mock('./rest', () => ({ storageSign: vi.fn(), storageDownload: vi.fn() }));
vi.mock('./logger', () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn() }));
vi.mock('./db', () => ({
  readSecret: vi.fn(async (id: string) => secrets.get(id) ?? null),
  updateSecret: vi.fn(async (id: string, v: string) => void secrets.set(id, v)),
  markTargetProgress: vi.fn(),
  callRpc: vi.fn(),
  rest: vi.fn(async (path: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'PATCH') {
      patches.push(JSON.parse(init.body ?? '{}').expires_at);
      return null;
    }
    if (path.includes('channel_tokens')) return row ? [row] : [];
    return null;
  }),
}));

import { ensureToken } from './threads.js';

type Reply = { status: number; body: unknown };
let routes: { refresh: Reply; me: Record<string, Reply> };

function bundle(secretId: string, expiresAt: string | null = null): any {
  return {
    target: { id: '', provider: 'threads', caption: null, options: {}, status: 'x' },
    post: { id: '', title: '', body: '' },
    media: [],
    channel: { id: 'ch1', external_id: '123', instance_url: null, metadata: {} },
    secrets: { access_secret_id: secretId, refresh_secret_id: null, expires_at: expiresAt },
  };
}

beforeEach(() => {
  secrets.clear();
  patches.length = 0;
  row = null;
  routes = { refresh: { status: 200, body: {} }, me: {} };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { headers?: Record<string, string> }) => {
    const reply = url.includes('refresh_access_token')
      ? routes.refresh
      : routes.me[String(init?.headers?.Authorization ?? '').replace('Bearer ', '')] ?? { status: 400, body: { error: { code: 190 } } };
    return { ok: reply.status < 300, status: reply.status, json: async () => reply.body } as Response;
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe('Threads ensureToken: auth-dead needs proof', () => {
  it('extends a near-expiry token', async () => {
    secrets.set('s1', 'tokA');
    routes.refresh = { status: 200, body: { access_token: 'tokA', expires_in: 5184000 } };
    await expect(ensureToken(bundle('s1'))).resolves.toBe('tokA');
    expect(patches).toHaveLength(1);
  });

  it('keeps a token whose refresh is refused with 190 but still reads /me', async () => {
    secrets.set('s1', 'tokA');
    routes.refresh = { status: 400, body: { error: { code: 190, message: 'Error validating access token' } } };
    routes.me.tokA = { status: 200, body: { id: '123' } };
    await expect(ensureToken(bundle('s1'))).resolves.toBe('tokA');
    // Stamped to retry in about a day, not marked dead.
    const days = (Date.parse(patches[0]) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(16);
    expect(days).toBeLessThan(18);
  });

  it('follows a secret a re-import replaced instead of calling the channel dead', async () => {
    // The bundle still names s1, which the re-import deleted.
    secrets.set('s2', 'tokB');
    row = { access_token_secret_id: 's2', refresh_token_secret_id: null, expires_at: new Date(Date.now() + 40 * 86_400_000).toISOString() };
    await expect(ensureToken(bundle('s1'))).resolves.toBe('tokB');
  });

  it('still reports a truly dead login', async () => {
    secrets.set('s1', 'tokA');
    routes.refresh = { status: 401, body: { error: { code: 190 } } };
    await expect(ensureToken(bundle('s1'))).rejects.toThrow(/session expired/);
  });

  it('reports dead when the secret is gone and no row replaces it', async () => {
    await expect(ensureToken(bundle('s1'))).rejects.toThrow(/session expired/);
  });

  it('does not call Meta for a token with runway', async () => {
    secrets.set('s1', 'tokA');
    const far = new Date(Date.now() + 40 * 86_400_000).toISOString();
    await expect(ensureToken(bundle('s1', far))).resolves.toBe('tokA');
    expect(fetch).not.toHaveBeenCalled();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// One channel with its token row; the networks answer per access token.
const m = vi.hoisted(() => ({
  channel: null as any,
  secrets: new Map<string, string>(),
  patches: [] as any[],
  rpc: [] as string[],
}));
vi.mock('sharp', () => ({ default: () => ({}) }));
vi.mock('./storage', () => ({ r2PutObject: vi.fn(), r2Remove: vi.fn() }));
vi.mock('./logger', () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), err: vi.fn() }));
vi.mock('./db', async (orig) => ({
  ...(await orig<object>()),
  readSecret: async (id: string) => m.secrets.get(id) ?? null,
  updateSecret: async (id: string, v: string) => void m.secrets.set(id, v),
  callRpc: async (name: string) => { m.rpc.push(name); return true; },
  rest: async (path: string, init?: any) => {
    if (init?.method === 'PATCH') { m.patches.push(typeof init.body === 'string' ? JSON.parse(init.body) : init.body); return null; }
    if (path.includes('/connected_channels')) return [m.channel];
    if (path.includes('/channel_tokens')) return [m.channel.channel_tokens];
    return [];
  },
}));

import { looksLikeRefusedLogin, probeLogin } from './loginCheck.js';
import { checkRefusedLogin, refreshChannelToken } from './refresh.js';

type Reply = { status: number; body?: unknown };
let me: Record<string, Reply>;
let renew: Reply;
let calls: string[];
const LATER = new Date(Date.now() + 20 * 86_400_000).toISOString();
const DEAD: Record<string, Reply> = {
  linkedin: { status: 401, body: { status: 401, code: 'AUTHENTICATION_FAILED', message: 'Could not authenticate' } },
  pinterest: { status: 401, body: { code: 2, message: 'Authentication failed.' } },
  threads: { status: 401, body: { error: { code: 190, message: 'Session has been invalidated' } } },
};
const statuses = () => m.patches.map((p) => p.status).filter(Boolean);
let n = 0;

beforeEach(() => {
  vi.stubEnv('WORKER_SUPABASE_URL', 'http://db.test');
  vi.stubEnv('WORKER_SERVICE_ROLE_KEY', 'k');
  for (const k of ['LI_CLIENT_ID', 'LI_CLIENT_SECRET', 'PIN_CLIENT_ID', 'PIN_CLIENT_SECRET']) vi.stubEnv(k, 'x');
  m.patches.length = 0; m.rpc.length = 0; m.secrets.clear(); calls = []; me = {}; renew = { status: 400, body: { error: 'invalid_grant' } };
  m.secrets.set('a', 'old'); m.secrets.set('r', 'refresh');
  vi.stubGlobal('fetch', async (url: string, init?: any) => {
    const u = String(url);
    calls.push(u);
    if (init?.method === 'PATCH') {
      const b = JSON.parse(init.body);
      m.patches.push(b);
      return { ok: true, status: 204, text: async () => '', json: async () => null };
    }
    const r = /oauth.*token|refresh_access_token|accessToken/i.test(u) ? renew : me[String(init?.headers?.Authorization ?? '').replace('Bearer ', '')] ?? { status: 500, body: null };
    return { ok: r.status < 300, status: r.status, json: async () => r.body ?? {}, text: async () => JSON.stringify(r.body ?? {}) };
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

function channel(provider: string, status = 'connected') {
  m.channel = {
    id: `ch${++n}`, workspace_id: 'w', provider, external_id: '1', instance_url: null, metadata: {}, oauth_app_id: null, status,
    channel_tokens: { access_token_secret_id: 'a', refresh_token_secret_id: provider === 'threads' ? null : 'r', expires_at: LATER },
  };
  return m.channel.id as string;
}

describe('probeLogin', () => {
  it.each(Object.keys(DEAD))('%s: only a clear refusal is dead', async (p) => {
    me.old = DEAD[p];
    expect(await probeLogin(p, 'old')).toBe('dead');
    me.old = { status: 200, body: { id: '1' } };
    expect(await probeLogin(p, 'old')).toBe('alive');
    for (const r of [{ status: 429 }, { status: 500 }, { status: 503 }]) {
      me.old = r;
      expect(await probeLogin(p, 'old')).toBe('unknown');
    }
    vi.stubGlobal('fetch', async () => { throw new Error('network'); });
    expect(await probeLogin(p, 'old')).toBe('unknown');
  });

  it('a missing permission is not a dead login', async () => {
    me.old = { status: 401, body: { code: 3, message: 'Your token is missing the following scopes: user_accounts:read' } };
    expect(await probeLogin('pinterest', 'old')).toBe('unknown');
    me.old = { status: 403, body: { message: 'Not enough permissions to access: GET /me' } };
    expect(await probeLogin('linkedin', 'old')).toBe('alive');
  });
});

describe('refreshChannelToken asks the network, not only the date', () => {
  it.each(Object.keys(DEAD))('%s: a login ended early is marked expired and people are told', async (p) => {
    channel(p);
    me.old = DEAD[p];
    if (p === 'threads') renew = DEAD.threads;
    if (p === 'pinterest') renew = DEAD.pinterest;
    expect(await refreshChannelToken(m.channel.id)).toBe('skipped');
    expect(statuses()).toEqual(['expired']);
    expect(m.rpc).toContain('notify_channel_expired');
  });

  it.each(Object.keys(DEAD))('%s: a working login stays connected without a renewal', async (p) => {
    channel(p);
    me.old = { status: 200, body: { id: '1' } };
    expect(await refreshChannelToken(m.channel.id)).toBe('refreshed');
    expect(statuses()).toEqual(['connected']);
    expect(calls.filter((u) => /token/i.test(u))).toEqual([]);
  });

  it('a renewal that works saves the account', async () => {
    channel('linkedin');
    me.old = DEAD.linkedin;
    me.new = { status: 200, body: { id: '1' } };
    renew = { status: 200, body: { access_token: 'new', expires_in: 5184000 } };
    expect(await refreshChannelToken(m.channel.id)).toBe('refreshed');
    expect(statuses()).toEqual(['connected']);
    expect(m.rpc).not.toContain('notify_channel_expired');
  });

  it('an outage changes nothing: a connected account stays, an expired one is not switched back on', async () => {
    channel('linkedin');
    me.old = { status: 503 };
    await refreshChannelToken(m.channel.id);
    expect(statuses()).toEqual(['connected']);
    m.patches.length = 0;
    channel('linkedin', 'expired');
    expect(await refreshChannelToken(m.channel.id)).toBe('skipped');
    expect(m.patches).toEqual([]);
  });

  it('an expired account with a dead login is not switched back on by its date', async () => {
    channel('linkedin', 'expired');
    me.old = DEAD.linkedin;
    await refreshChannelToken(m.channel.id);
    expect(statuses()).toEqual(['expired']);
    expect(m.rpc).not.toContain('notify_channel_expired');
  });
});

describe('checkRefusedLogin after a refused post', () => {
  it('knows a refused login from other errors', () => {
    for (const s of ['LinkedIn session expired, reconnect LinkedIn.', 'Authentication failed.', 'Error validating access token', 'Could not post (401)']) expect(looksLikeRefusedLogin(s)).toBe(true); // gitleaks:allow (plain words)
    for (const s of ['Duplicate post', 'Image is too large', 'LinkedIn rate limit hit, the job will retry shortly.', 'Post 4012 not found']) expect(looksLikeRefusedLogin(s)).toBe(false);
  });

  it('marks the account at the first refused post, and asks once per 10 minutes', async () => {
    const id = channel('linkedin');
    me.old = DEAD.linkedin;
    await checkRefusedLogin(id, 'linkedin', 'LinkedIn session expired, reconnect LinkedIn.');
    expect(statuses()).toEqual(['expired']);
    calls.length = 0;
    await checkRefusedLogin(id, 'linkedin', 'LinkedIn session expired, reconnect LinkedIn.');
    expect(calls).toEqual([]);
  });

  it('does nothing for another error or a network it cannot check, and never throws', async () => {
    await checkRefusedLogin(channel('linkedin'), 'linkedin', 'Duplicate post');
    await checkRefusedLogin(channel('x'), 'x', 'X session expired, reconnect X.');
    expect(calls).toEqual([]);
    const id = channel('facebook');
    me.old = { status: 500 };
    await expect(checkRefusedLogin(id, 'facebook', 'session expired')).resolves.toBeUndefined();
    expect(statuses()).toEqual([]);
  });
});

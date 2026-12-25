import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('sharp', () => ({ default: () => ({}) }));
vi.mock('./storage', () => ({ r2PutObject: vi.fn(), r2Remove: vi.fn() }));
vi.mock('./rest', () => ({ storageSign: vi.fn(), storageDownload: vi.fn(), storageChunks: vi.fn(), storageHeadSize: vi.fn() }));
vi.mock('./logger', () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn() }));
vi.mock('./db', () => ({ readSecret: vi.fn(), updateSecret: vi.fn(), markTargetProgress: vi.fn(), callRpc: vi.fn(), rest: vi.fn() }));

import { publishOne } from './threads.js';
import { xTokenHiccup } from './x.js';

let publishes: unknown[];
let status: string;
let publishCalls: number;
const post = { threadsId: '1', token: 't', text: 'Hello', kind: 'TEXT' as const, fast: true };

beforeEach(() => {
  vi.useFakeTimers();
  publishCalls = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string }) => {
    const reply = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
    if (url.includes('threads_publish')) return reply(publishes[Math.min(publishCalls++, publishes.length - 1)]);
    if (init?.method === 'POST') return reply({ id: 'container' });
    if (url.includes('/container?')) return reply({ status });
    return reply({ data: [{ id: 'live1', text: 'Hello', timestamp: new Date().toISOString() }] });
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const unknown = { error: { code: 1, message: 'An unknown error has occurred.' } };
const run = async () => {
  const p = publishOne(post).then((id) => ({ id }), (e) => ({ err: String(e.message) }));
  await vi.runAllTimersAsync();
  return p;
};

describe('Threads publish answering "unknown error"', () => {
  it('tries again when the post is not out yet', async () => {
    publishes = [unknown, { id: 'p1' }];
    status = 'FINISHED';
    expect(await run()).toEqual({ id: 'p1' });
    expect(publishCalls).toBe(2);
  });
  it('does not post twice when it went out anyway', async () => {
    publishes = [unknown];
    status = 'PUBLISHED';
    expect(await run()).toEqual({ id: 'live1' });
    expect(publishCalls).toBe(1);
  });
  it('gives up when it cannot tell', async () => {
    publishes = [unknown];
    status = 'ERROR';
    expect(await run()).toHaveProperty('err');
    expect(publishCalls).toBe(1);
  });
});

describe('xTokenHiccup', () => {
  it('separates a wobble from a dead login', () => {
    expect(xTokenHiccup(400, { error_description: 'Value passed for the client id was invalid.' })).toBe(true);
    expect(xTokenHiccup(503, {})).toBe(true);
    expect(xTokenHiccup(400, { error_description: 'Value passed for the token was invalid.' })).toBe(false);
  });
});

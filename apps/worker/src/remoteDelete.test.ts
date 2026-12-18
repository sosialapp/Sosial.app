import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./stats', () => ({
  accessToken: vi.fn(async () => 'EAAtok'),
  blueskySession: vi.fn(),
  bskyApi: vi.fn(),
  getChannel: vi.fn(),
}));

import { DeleteUnsupported, deleteOnNetwork, isGone } from './remoteDelete';
import { accessToken } from './stats';

const UNSUPPORTED =
  "Unsupported delete request. Object with ID '1797' does not exist, cannot be loaded due to missing permissions, or does not support this operation.";

const ig = { provider: 'instagram', id: 'ch', external_id: 'ig' } as never;
const tok = {} as never;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** Answers DELETE calls with `del` and GET (still-live check) calls with `get`. */
function stubFetch(del: () => Response, get: () => Response) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url.split('?')[0]}`);
    return init?.method === 'DELETE' ? del() : get();
  }));
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('isGone', () => {
  it('treats Meta\'s "unsupported delete request" as refused, not gone', () => {
    expect(isGone(UNSUPPORTED)).toBe(false);
    expect(isGone('(#100) The post has been deleted')).toBe(true);
    expect(isGone('Message to delete not found')).toBe(true);
  });
});

describe('Instagram delete', () => {
  it('is deleted only once the post no longer loads', async () => {
    stubFetch(() => json(200, { success: true }), () => json(400, { error: { message: 'does not exist' } }));
    await expect(deleteOnNetwork(ig, tok, '1797')).resolves.toBe('deleted');
  });

  it('refuses at once for an Instagram-login token, without calling Meta', async () => {
    const calls = stubFetch(() => json(200, { success: true }), () => json(200, { id: '1797' }));
    vi.mocked(accessToken).mockResolvedValueOnce('IGAAtoken');
    await expect(deleteOnNetwork(ig, tok, '1797')).rejects.toThrow(/Instagram app/);
    expect(calls).toEqual([]);
  });

  it('says to use the app when Meta answers "unsupported delete request"', async () => {
    stubFetch(() => json(400, { error: { message: UNSUPPORTED } }), () => json(200, { id: '1797' }));
    await expect(deleteOnNetwork(ig, tok, '1797')).rejects.toBeInstanceOf(DeleteUnsupported);
  });

  it('does not believe a yes while the post still loads', async () => {
    stubFetch(() => json(200, { success: true }), () => json(200, { id: '1797' }));
    const err = await deleteOnNetwork(ig, tok, '1797').catch((e) => e);
    expect(err).toBeInstanceOf(DeleteUnsupported);
    expect(String(err.message)).toMatch(/Instagram app/);
  });
});

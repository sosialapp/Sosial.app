import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./stats', () => ({
  accessToken: vi.fn(async () => 'EAAtok'),
  blueskySession: vi.fn(),
  bskyApi: vi.fn(),
  getChannel: vi.fn(),
}));

vi.mock('./db', () => ({ rest: vi.fn(async () => []) }));

import { DeleteUnsupported, deleteOnNetwork, handleDeletePostTarget, isGone } from './remoteDelete';
import { rest } from './db';
import { accessToken, getChannel } from './stats';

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

describe('delete from the networks too (p333)', () => {
  const job = (payload: Record<string, unknown>) => ({ id: 1, payload }) as never;
  const full = { post_target_id: 't1', channel_id: 'ch', provider: 'facebook', remote_id: '4730', channel_post_id: 'cp1' };
  const fb = (status = 'connected') =>
    vi.mocked(getChannel).mockResolvedValueOnce({ c: { id: 'ch', provider: 'facebook', external_id: 'pg', status }, t: {} } as never);
  const patches = () => vi.mocked(rest).mock.calls.map(([url, init]) => [url, JSON.parse(String((init as RequestInit)?.body ?? 'null'))]);
  afterEach(() => vi.mocked(rest).mockClear());

  it('deletes the post from the job alone, its Sosial row is already gone', async () => {
    fb();
    const calls = stubFetch(() => json(200, { success: true }), () => json(400, {}));
    await handleDeletePostTarget(job(full));
    expect(calls).toEqual(['DELETE https://graph.facebook.com/v27.0/4730']);
    expect(patches()).toEqual([['/rest/v1/channel_posts?id=eq.cp1', expect.objectContaining({ delete_outcome: 'deleted', delete_error: null })]]);
  });

  it('fails, so it is retried, when the network refuses', async () => {
    fb();
    stubFetch(() => json(500, { error: { message: 'try later' } }), () => json(200, {}));
    await expect(handleDeletePostTarget(job(full))).rejects.toThrow('try later');
    expect(patches()[0][1]).toEqual({ delete_error: 'Facebook refused the delete: try later' });
  });

  it('calls no network for an old job without the id, or a disconnected channel', async () => {
    const calls = stubFetch(() => json(200, {}), () => json(200, {}));
    await handleDeletePostTarget(job({ post_target_id: 't1' }));
    fb('expired');
    await handleDeletePostTarget(job(full));
    expect(calls).toEqual([]);
    expect(patches()[0][1].delete_error).toMatch(/disconnected/);
  });
});

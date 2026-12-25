import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./db', () => ({ readSecret: async () => 'key' }));

import { publishErrorKind } from './publishErrors';
import { publishVkTarget, VK_NO_MEDIA } from './vk';

const realFetch = globalThis.fetch;
let calls: { method: string; body: Record<string, string> }[] = [];
beforeEach(() => {
  calls = [];
  globalThis.fetch = vi.fn(async (url: any, init: any) => {
    calls.push({ method: String(url).split('/').pop()!, body: Object.fromEntries(init.body.entries()) });
    return new Response(JSON.stringify({ response: { post_id: 7 } }));
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; });

const bundle = (media: { kind: string }[], body = 'Hello https://example.test') => ({
  target: { id: 't', provider: 'vk', caption: null, options: null, status: 'queued' },
  post: { id: 'p', title: '', body },
  media: media.map((m, i) => ({ storage_path: 'x', mime_type: null, position: i, ...m })),
  channel: { id: 'c', external_id: '123', instance_url: null, metadata: null },
  secrets: { access_secret_id: 's', refresh_secret_id: null, expires_at: null },
});

describe('VK posts', () => {
  it('sends text and links as the community', async () => {
    const r = await publishVkTarget(bundle([]));
    expect(r.remoteUrl).toBe('https://vk.com/wall-123_7');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: 'wall.post', body: { owner_id: '-123', from_group: '1', message: 'Hello https://example.test' } });
  });

  it('refuses a photo or video before calling VK, with a reason that is not retried', async () => {
    for (const kind of ['image', 'video']) await expect(publishVkTarget(bundle([{ kind }]))).rejects.toThrow(VK_NO_MEDIA);
    expect(calls).toHaveLength(0);
    expect(publishErrorKind(VK_NO_MEDIA)).toBe('permanent');
  });
});

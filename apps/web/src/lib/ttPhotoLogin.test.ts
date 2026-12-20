import { describe, expect, it } from 'vitest';
import { missingPhotoLogin, photoLoginFor } from './ttPhotoLogin';
import type { ConnectedChannel } from './types';

const ch = (id: string, provider: string, display_name: string, metadata: Record<string, unknown> = {}): ConnectedChannel =>
  ({ id, workspace_id: 'w', provider, external_id: id, display_name, handle: null, instance_url: null, status: 'connected', metadata }) as ConnectedChannel;

describe('TikTok Business photo login', () => {
  const biz = ch('b', 'tiktok_business', 'Sosial', { displayName: 'Sosial', username: 'sosial.apps' });
  it('finds the original TikTok with the same name', () => {
    expect(photoLoginFor(biz, [biz, ch('o', 'tiktok', '@Sosial')])?.id).toBe('o');
  });
  it('counts the login kept with the channel', () => {
    const own = ch('k', 'tiktok_business', 'Shop', { ttPhotoLogin: true });
    expect(missingPhotoLogin([own], [own], true)).toEqual([]);
  });
  it('reports Business picks with no login, only for photo posts', () => {
    expect(missingPhotoLogin([biz], [biz, ch('o', 'tiktok', '@GATE')], true).map((c) => c.id)).toEqual(['b']);
    expect(missingPhotoLogin([biz], [biz], false)).toEqual([]);
  });
});

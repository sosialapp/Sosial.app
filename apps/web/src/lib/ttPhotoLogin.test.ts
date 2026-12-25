import { describe, expect, it } from 'vitest';
import { canPostPhotos, missingPhotoLogin, photoLoginFor, photoLoginRefusal } from './ttPhotoLogin';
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

describe('photo readiness for the API and MCP', () => {
  const biz = ch('b', 'tiktok_business', 'Sosial', { displayName: 'Sosial' });
  it('is ready with its own login or a same-name original TikTok', () => {
    expect(canPostPhotos(ch('k', 'tiktok_business', 'Shop', { ttPhotoLogin: true }), [])).toBe(true);
    expect(canPostPhotos(biz, [biz, ch('o', 'tiktok', 'Sosial')])).toBe(true);
    expect(canPostPhotos(biz, [biz])).toBe(false);
    expect(canPostPhotos(ch('x', 'instagram', 'IG'), [])).toBe(true);
  });
  it('names the accounts that still need the approval', () => {
    expect(photoLoginRefusal([])).toBeNull();
    const why = photoLoginRefusal([{ ...biz, handle: '@gta7vii' } as ConnectedChannel]);
    expect(why).toContain('@gta7vii');
    expect(why).toContain('Videos post without it');
  });
});

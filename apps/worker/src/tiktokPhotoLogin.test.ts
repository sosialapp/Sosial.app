import { describe, expect, it } from 'vitest';
import { needsPhotoLogin, normName, pickPhotoChannel } from './tiktokPhotoLogin';

const orig = (id: string, display_name: string | null) => ({ id, display_name, metadata: {} });

describe('TikTok Business photos through the original login', () => {
  it('compares names without @, case or spaces', () => {
    expect(normName(' @Sosial ')).toBe('sosial');
  });

  it('picks the original connection with the same name', () => {
    const hit = pickPhotoChannel({ displayName: 'Sosial', username: 'sosial.apps' }, [orig('a', '@GATE'), orig('b', '@Sosial')]);
    expect(hit?.id).toBe('b');
  });

  it('matches the username too', () => {
    expect(pickPhotoChannel({ displayName: 'Shop', username: 'bumble.bae' }, [orig('a', '@bumble.bae')])?.id).toBe('a');
  });

  it('prefers the explicit link', () => {
    const hit = pickPhotoChannel({ displayName: 'Sosial', ttPhotoChannelId: 'x' }, [orig('b', '@Sosial'), orig('x', '@Other')]);
    expect(hit?.id).toBe('x');
  });

  it('picks nothing when two accounts share the name, or none matches', () => {
    expect(pickPhotoChannel({ displayName: 'Sosial' }, [orig('a', '@Sosial'), orig('b', 'sosial')])).toBeNull();
    expect(pickPhotoChannel({ displayName: 'Sosial' }, [orig('a', '@GATE')])).toBeNull();
    expect(pickPhotoChannel({}, [orig('a', '@GATE')])).toBeNull();
  });

  it('names the account in the login hint', () => {
    expect(needsPhotoLogin('sosial.apps')).toContain('@sosial.apps');
  });
});

describe('private TikTok posts in comment sync', () => {
  it('skips a lone publish id, keeps real video ids', async () => {
    const { isTikTokPublishIdOnly } = await import('./sync.js');
    expect(isTikTokPublishIdOnly('p_pub_url~v2.7721434793456486420')).toBe(true);
    expect(isTikTokPublishIdOnly('7584,v_pub_url~v2.1')).toBe(false);
    expect(isTikTokPublishIdOnly('7584123')).toBe(false);
  });
});

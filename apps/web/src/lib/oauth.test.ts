import { describe, expect, it } from 'vitest';
import { authorizeUrl, redirectFor, redirectUriFor } from './oauth';

describe('X OAuth scopes', () => {
  const cfg = { x: { client_id: 'x-client' } };
  const url = (xInbox: boolean) => new URL(authorizeUrl({
    provider: 'x',
    config: cfg,
    redirectUri: 'https://example.com/auth.html',
    state: 'nonce',
    challenge: 'challenge',
    xInbox,
  }));
  it('asks for publishing scopes only when messages are not requested', () => {
    const scopes = (url(false).searchParams.get('scope') ?? '').split(' ');
    expect(scopes).toContain('tweet.write');
    expect(scopes).toContain('media.write');
    expect(scopes).not.toContain('dm.read');
    expect(scopes).not.toContain('dm.write');
  });
  it('adds DM scopes when requested', () => {
    const scopes = (url(true).searchParams.get('scope') ?? '').split(' ');
    expect(scopes).toContain('dm.read');
    expect(scopes).toContain('dm.write');
  });
});

describe('TikTok Business OAuth', () => {
  it('uses a trailing-slash redirect distinct from normal TikTok', () => {
    expect(redirectUriFor('tiktok_business', 'https://social.example.com')).toBe(
      'https://social.example.com/api/oauth/tiktok-business/',
    );
    expect(redirectUriFor('tiktok', 'https://social.example.com')).toBe('https://social.example.com/auth.html');
  });

  it('does not apply the TikTok Business redirect override to other providers', () => {
    const config = {
      tiktok_business: { redirect_uri: 'https://social.example.com/api/oauth/tiktok-business/' },
    };
    expect(redirectFor('tiktok', config, 'https://social.example.com')).toBe('https://social.example.com/auth.html');
    expect(redirectFor('tiktok_business', config, 'https://social.example.com')).toBe(
      'https://social.example.com/api/oauth/tiktok-business/',
    );
  });

  it('asks for Accounts and Business Messaging scopes with client_key', () => {
    const url = new URL(
      authorizeUrl({
        provider: 'tiktok_business',
        config: { tiktok_business: { client_id: 'biz-app-id' } },
        redirectUri: redirectUriFor('tiktok_business', 'https://social.example.com'),
        state: 'nonce',
      }),
    );
    expect(url.searchParams.get('client_key')).toBe('biz-app-id');
    expect(url.searchParams.get('redirect_uri')).toBe('https://social.example.com/api/oauth/tiktok-business/');
    const scopes = (url.searchParams.get('scope') ?? '').split(',');
    expect(scopes).toContain('comment.list');
    expect(scopes).toContain('comment.list.manage');
    expect(scopes).toContain('message.list.read');
    expect(scopes).toContain('message.list.send');
  });

  it('uses the portal authorization URL client_key and scopes when configured', () => {
    const url = new URL(
      authorizeUrl({
        provider: 'tiktok_business',
        config: {
          tiktok_business: {
            client_id: 'biz-app-id',
            auth_url:
              'https://www.tiktok.com/v2/auth/authorize?client_key=portal-key&scope=user.info.basic%2Ccomment.list&response_type=code&redirect_uri=https%3A%2F%2Fexample.com%2Fcb%2F',
          },
        },
        redirectUri: redirectUriFor('tiktok_business', 'https://social.example.com'),
        state: 'nonce',
      }),
    );
    expect(url.searchParams.get('client_key')).toBe('portal-key');
    expect(url.searchParams.get('scope')).toBe('user.info.basic,comment.list');
    expect(url.searchParams.get('redirect_uri')).toBe('https://social.example.com/api/oauth/tiktok-business/');
    expect(url.searchParams.get('state')).toBe('nonce');
    expect(url.searchParams.get('disable_auto_auth')).toBe('1');
  });

  it('rejects a portal authorization URL outside tiktok.com', () => {
    expect(() =>
      authorizeUrl({
        provider: 'tiktok_business',
        config: {
          tiktok_business: {
            client_id: 'biz-app-id',
            auth_url: 'https://evil.example/v2/auth/authorize?client_key=x',
          },
        },
        redirectUri: redirectUriFor('tiktok_business', 'https://social.example.com'),
        state: 'nonce',
      }),
    ).toThrow(/tiktok\.com/);
  });
});

import { describe, expect, it } from 'vitest';
import {
  POST_STATUS_META,
  PROVIDER_META,
  TARGET_STATUS_META,
  formatList,
  isMultiFormat,
  postTypeOptions,
  providerMeta,
  isPublishableProvider,
  ttPrivacyOptionsFor,
} from './providers';

describe('providerMeta', () => {
  it('returns chrome for known providers', () => {
    expect(providerMeta('instagram').label).toBe('Instagram');
    expect(providerMeta('instagram').color).toBe('#E1306C');
  });

  it('falls back gracefully for unknown providers', () => {
    const meta = providerMeta('mystery');
    expect(meta.label).toBe('mystery');
    expect(meta.glyph).toBe('MY');
    expect(meta.color).toBe('#78716C');
  });

  it('publishes to TikTok Business like any channel', () => {
    expect(providerMeta('tiktok_business').label).toBe('TikTok Business');
    expect(isPublishableProvider('tiktok_business')).toBe(true);
    expect(isPublishableProvider('tiktok')).toBe(true);
  });
});

describe('status maps', () => {
  it('label every post status the schema allows', () => {
    const expected = ['draft', 'approval', 'queued', 'publishing', 'sent', 'partial', 'failed'];
    expect(Object.keys(POST_STATUS_META).sort()).toEqual([...expected].sort());
  });

  it('label every target status the schema allows', () => {
    const expected = ['pending', 'needs_approval', 'queued', 'publishing', 'ready', 'sent', 'failed', 'skipped'];
    expect(Object.keys(TARGET_STATUS_META).sort()).toEqual([...expected].sort());
  });

  it('gives every provider a distinct label', () => {
    const labels = Object.values(PROVIDER_META).map((m) => m.label);
    expect(new Set(labels).size).toBe(labels.length);
  });
});

describe('multi-format channels', () => {
  it('only Facebook and Instagram can send more than one format', () => {
    expect(isMultiFormat('facebook')).toBe(true);
    expect(isMultiFormat('instagram')).toBe(true);
    expect(isMultiFormat('tiktok')).toBe(false);
  });

  it('offer the combined choices in the same segmented control', () => {
    expect(postTypeOptions('facebook').map((o) => o.id)).toEqual(['post', 'reel', 'story', 'post+story', 'reel+story']);
    expect(postTypeOptions('instagram').map((o) => o.id)).toEqual(['post', 'reel', 'story', 'post+story', 'reel+story']);
    expect(postTypeOptions('tiktok').map((o) => o.id)).toEqual(['video', 'photo']);
  });

  it('splits the combined value into what the worker publishes', () => {
    expect(formatList('post+story', 'instagram')).toEqual(['post', 'story']);
    expect(formatList('reel+story', 'facebook')).toEqual(['reel', 'story']);
    expect(formatList('story+story', 'instagram')).toEqual(['story']);
    expect(formatList('post+nonsense', 'facebook')).toEqual(['post']);
    expect(formatList(undefined, 'facebook')).toEqual([]);
  });
});

describe('ttPrivacyOptionsFor', () => {
  it('intersects the stored options of every picked TikTok account', () => {
    expect(
      ttPrivacyOptionsFor([
        { provider: 'tiktok', metadata: { ttPrivacyOptions: ['PUBLIC_TO_EVERYONE', 'SELF_ONLY'] } },
        {
          provider: 'tiktok',
          metadata: { ttPrivacyOptions: ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'SELF_ONLY'] },
        },
      ]),
    ).toEqual(['PUBLIC_TO_EVERYONE', 'SELF_ONLY']);
  });

  it('falls back to the standard set when a channel has no stored menu', () => {
    expect(ttPrivacyOptionsFor([{ provider: 'tiktok', metadata: {} }]).sort()).toEqual(
      ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY'].sort(),
    );
  });

  it('returns nothing for empty menus or no TikTok channels', () => {
    expect(ttPrivacyOptionsFor([{ provider: 'tiktok', metadata: { ttPrivacyOptions: [] } }]).length).toBe(4);
    expect(ttPrivacyOptionsFor([{ provider: 'x', metadata: {} }])).toEqual([]);
    expect(ttPrivacyOptionsFor([])).toEqual([]);
  });
});

import { describe, expect, it } from 'vitest';
import { pricePostCreation, textHasLink } from './apiPaygPostPricing';
import { API_PAYG_PRICES_MICROS } from './apiPaygPricing';

describe('PAYG post creation pricing', () => {
  it('detects links without matching plain words', () => {
    expect(textHasLink('Read https://example.com/post')).toBe(true);
    expect(textHasLink('Visit shop.example.com today')).toBe(true);
    expect(textHasLink('Salam semua, apa khabar?')).toBe(false);
  });

  it('charges per non-X target and keeps drafts cheap', () => {
    const single = pricePostCreation({
      providers: ['instagram'],
      channels: [{ provider: 'instagram' }],
      text: 'hello',
      mode: 'now',
    });
    expect(single).toEqual({
      action: 'publish_target',
      amountMicros: API_PAYG_PRICES_MICROS.publish_target,
    });
    const two = pricePostCreation({
      providers: ['instagram', 'threads'],
      channels: [{ provider: 'instagram' }, { provider: 'threads' }],
      text: 'hello',
      mode: 'schedule',
    });
    expect(two.amountMicros).toBe(API_PAYG_PRICES_MICROS.publish_target * 2);
    const draft = pricePostCreation({
      providers: ['instagram'],
      channels: [{ provider: 'instagram' }],
      text: 'hello',
      mode: 'draft',
    });
    expect(draft).toEqual({
      action: 'profile_write',
      amountMicros: API_PAYG_PRICES_MICROS.profile_write,
    });
  });

  it('uses X plain and link pricing at 1.3x provider cost', () => {
    expect(
      pricePostCreation({
        providers: ['x'],
        channels: [{ provider: 'x' }],
        text: 'hello world',
        mode: 'now',
      }),
    ).toEqual({ action: 'x_post', amountMicros: API_PAYG_PRICES_MICROS.x_post });
    expect(
      pricePostCreation({
        providers: ['x'],
        channels: [{ provider: 'x' }],
        text: 'hello https://example.com',
        mode: 'now',
      }),
    ).toEqual({ action: 'x_link_post', amountMicros: API_PAYG_PRICES_MICROS.x_link_post });
    const mixed = pricePostCreation({
      providers: ['instagram', 'x'],
      channels: [{ provider: 'instagram' }, { provider: 'x' }],
      text: 'hello',
      mode: 'now',
    });
    expect(mixed.action).toBe('publish_target');
    expect(mixed.amountMicros).toBe(
      API_PAYG_PRICES_MICROS.publish_target + API_PAYG_PRICES_MICROS.x_post,
    );
  });
});

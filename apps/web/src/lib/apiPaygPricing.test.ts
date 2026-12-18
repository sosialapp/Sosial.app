import { describe, expect, it } from 'vitest';
import { API_PAYG_PRICES_MICROS, apiPaygPriceMicros } from './apiPaygPricing';

describe('API PAYG price book', () => {
  it('uses micro-dollars and prices reads, writes and publish targets correctly', () => {
    expect(apiPaygPriceMicros('read')).toBe(500); // $0.0005
    expect(apiPaygPriceMicros('profile_write')).toBe(500); // $0.0005
    expect(apiPaygPriceMicros('webhook_delivery')).toBe(500); // $0.0005
    expect(apiPaygPriceMicros('publish_target')).toBe(10_000); // $0.01
    expect(apiPaygPriceMicros('comment_reply')).toBe(2_000); // $0.002
    expect(apiPaygPriceMicros('dm_send')).toBe(2_000); // $0.002
    expect(apiPaygPriceMicros('dm_start')).toBe(2_000); // $0.002
    expect(apiPaygPriceMicros('remote_edit_delete')).toBe(2_000); // $0.002
    expect(apiPaygPriceMicros('comment_moderate')).toBe(1_000); // $0.001
  });

  it('keeps connecting a social account free', () => {
    expect(apiPaygPriceMicros('connect_account')).toBe(0);
  });

  it('keeps X at 1.3x the provider cost', () => {
    expect(API_PAYG_PRICES_MICROS.x_post).toBe(Math.round(15_000 * 1.3)); // $0.0195
    expect(API_PAYG_PRICES_MICROS.x_link_post).toBe(Math.round(200_000 * 1.3)); // $0.26
    expect(API_PAYG_PRICES_MICROS.x_read).toBe(Math.round(5_000 * 1.3)); // $0.0065
  });

  it('has no other free action', () => {
    for (const [key, value] of Object.entries(API_PAYG_PRICES_MICROS)) {
      if (key === 'connect_account') continue;
      expect(value).toBeGreaterThan(0);
    }
  });
});

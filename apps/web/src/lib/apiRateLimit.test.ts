import { describe, expect, it } from 'vitest';
import { rateLimitBlockedResponse, rateLimitHeaders, type RateLimitInfo } from './apiRateLimit';

describe('apiRateLimit', () => {
  it('reports limit, remaining and reset headers', () => {
    const info: RateLimitInfo = {
      allowed: true,
      limit: 120,
      remaining: 118,
      reset: 1_800_000_000,
      retryAfterSeconds: 30,
    };
    expect(rateLimitHeaders(info)).toEqual({
      'X-RateLimit-Limit': '120',
      'X-RateLimit-Remaining': '118',
      'X-RateLimit-Reset': '1800000000',
    });
  });

  it('returns 429 with Retry-After when the shared budget is spent', async () => {
    const res = rateLimitBlockedResponse({
      allowed: false,
      limit: 120,
      remaining: 0,
      reset: 1_800_000_000,
      retryAfterSeconds: 17,
    });
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('17');
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('0');
    expect(await res.json()).toMatchObject({ code: 'rate_limited', limit: 120, retry_after_seconds: 17 });
  });

  it('fails closed with 503 when the limiter counter is unavailable', () => {
    const res = rateLimitBlockedResponse({
      allowed: false,
      limit: 0,
      remaining: 0,
      reset: 1_800_000_000,
      retryAfterSeconds: 60,
      unavailable: true,
    });
    expect(res.status).toBe(503);
    expect(res.headers.get('Retry-After')).toBe('60');
  });
});

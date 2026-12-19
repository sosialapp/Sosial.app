import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { signPull } from './mediaPull';

// The web route verifies with the same rule (apps/web/src/lib/mediaPull.ts):
// base64url(JSON claim) + "." + base64url(HMAC-SHA256(secret, "media-pull:" + body)).
function expected(secret: string, claim: { p: string; e: number }): string {
  const body = Buffer.from(JSON.stringify(claim), 'utf8').toString('base64url');
  return `${body}.${createHmac('sha256', secret).update(`media-pull:${body}`).digest('base64url')}`;
}

describe('media pull tokens', () => {
  it('signs exactly the way the web route verifies', () => {
    const claim = { p: 'ws/post/0-a.mp4', e: 1800000060 };
    expect(signPull('test-secret', claim)).toBe(expected('test-secret', claim));
  });
});

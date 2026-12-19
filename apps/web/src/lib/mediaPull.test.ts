import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { signPull, verifyPull } from './mediaPull';

describe('media pull tokens', () => {
  const secret = 'test-secret';
  const now = 1_800_000_000;

  it('round-trips a genuine token', () => {
    const t = signPull(secret, { p: 'ws/post/0-a.mp4', e: now + 60 });
    expect(verifyPull(secret, t, now)).toEqual({ p: 'ws/post/0-a.mp4', e: now + 60 });
  });

  it('refuses expired, tampered and foreign tokens', () => {
    const t = signPull(secret, { p: 'ws/post/0-a.mp4', e: now + 60 });
    expect(verifyPull(secret, t, now + 61)).toBeNull();
    expect(verifyPull('other', t, now)).toBeNull();
    const [, sig] = t.split('.');
    const forged = Buffer.from(JSON.stringify({ p: 'ws/other.mp4', e: now + 60 })).toString('base64url');
    expect(verifyPull(secret, `${forged}.${sig}`, now)).toBeNull();
    expect(verifyPull('', t, now)).toBeNull();
  });

  it('verifies a token minted the way the worker does (apps/worker/src/mediaPull.ts)', () => {
    const body = Buffer.from(JSON.stringify({ p: 'ws/post/0-a.mp4', e: now + 60 }), 'utf8').toString('base64url');
    const sig = createHmac('sha256', secret).update(`media-pull:${body}`).digest('base64url');
    expect(verifyPull(secret, `${body}.${sig}`, now)).toEqual({ p: 'ws/post/0-a.mp4', e: now + 60 });
  });

  it('refuses path escapes', () => {
    expect(verifyPull(secret, signPull(secret, { p: '../x', e: now + 60 }), now)).toBeNull();
    expect(verifyPull(secret, signPull(secret, { p: '/abs', e: now + 60 }), now)).toBeNull();
  });
});

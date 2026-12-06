'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { makeAuth, safeEqual, bearerOf } = require('./auth');

function run(mw, req) {
  return new Promise((resolve) => {
    const res = {
      code: 200,
      status(c) { this.code = c; return this; },
      json(b) { resolve({ next: false, code: this.code, body: b, req }); },
    };
    mw(req, res, () => resolve({ next: true, req }));
  });
}

function fakeFetch(valid) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init });
    const tok = String(init.headers.Authorization).replace('Bearer ', '');
    if (valid[tok]) return { ok: true, json: async () => ({ id: valid[tok] }) };
    return { ok: false, json: async () => ({}) };
  };
  f.calls = calls;
  return f;
}

test('helpers', () => {
  assert.equal(safeEqual('abc', 'abc'), true);
  assert.equal(safeEqual('abc', 'abd'), false);
  assert.equal(safeEqual('', ''), false);
  assert.equal(safeEqual(undefined, ''), false);
  assert.equal(bearerOf({ headers: { authorization: 'Bearer t1' } }), 't1');
  assert.equal(bearerOf({ headers: {} }), '');
});

test('worker key passes without a token', async () => {
  const mw = makeAuth({ uploadKey: 'K', authUrl: 'http://gw', anonKey: 'A', fetchImpl: fakeFetch({}) });
  const r = await run(mw, { query: { key: 'K' }, headers: {} });
  assert.equal(r.next, true);
});

test('wrong key and no token is refused', async () => {
  const mw = makeAuth({ uploadKey: 'K', authUrl: 'http://gw', anonKey: 'A', fetchImpl: fakeFetch({}) });
  const r = await run(mw, { query: { key: 'nope' }, headers: {} });
  assert.equal(r.code, 401);
});

test('valid user token passes, invalid is refused', async () => {
  const f = fakeFetch({ good: 'user-1' });
  const mw = makeAuth({ uploadKey: 'K', authUrl: 'http://gw/', anonKey: 'A', fetchImpl: f });
  const ok = await run(mw, { query: {}, headers: { authorization: 'Bearer good' } });
  assert.equal(ok.next, true);
  assert.equal(ok.req.uploaderId, 'user-1');
  assert.equal(f.calls[0].url, 'http://gw/auth/v1/user');
  assert.equal(f.calls[0].init.headers.apikey, 'A');
  const bad = await run(mw, { query: {}, headers: { authorization: 'Bearer bad' } });
  assert.equal(bad.code, 401);
});

test('verified tokens are cached', async () => {
  const f = fakeFetch({ good: 'u' });
  const mw = makeAuth({ uploadKey: 'K', authUrl: 'http://gw', anonKey: 'A', fetchImpl: f });
  for (let i = 0; i < 5; i++) await run(mw, { query: {}, headers: { authorization: 'Bearer good' } });
  assert.equal(f.calls.length, 1);
});

test('per-user hourly budget', async () => {
  let t = 1_000_000;
  const mw = makeAuth({ uploadKey: 'K', authUrl: 'http://gw', anonKey: 'A', perHour: 3, fetchImpl: fakeFetch({ g: 'u' }), now: () => t });
  const req = () => ({ query: {}, headers: { authorization: 'Bearer g' } });
  for (let i = 0; i < 3; i++) assert.equal((await run(mw, req())).next, true);
  assert.equal((await run(mw, req())).code, 429);
  t += 3601 * 1000; // an hour later the budget is back (token re-verified)
  assert.equal((await run(mw, req())).next, true);
});

test('auth service down means refused, not open', async () => {
  const mw = makeAuth({ uploadKey: 'K', authUrl: 'http://gw', anonKey: 'A', fetchImpl: async () => { throw new Error('down'); } });
  const r = await run(mw, { query: {}, headers: { authorization: 'Bearer x' } });
  assert.equal(r.code, 401);
});

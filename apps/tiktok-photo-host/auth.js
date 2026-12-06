'use strict';
/**
 * Who may upload.
 *
 *   1. The cloud worker (server side) sends ?key=UPLOAD_KEY. The key never
 *      leaves the server, so it is safe there.
 *   2. The mobile app sends `Authorization: Bearer <Supabase access token>`
 *      of the signed-in user. The token is checked against Supabase Auth
 *      (GET /auth/v1/user), so no shared secret ships inside the app.
 *
 * Verified tokens are cached briefly so a 35-photo carousel costs one auth
 * call, and each user gets a per-hour upload budget so a signed-in account
 * can't turn this into free image hosting.
 */
const crypto = require('crypto');

function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

function bearerOf(req) {
  const h = String(req.headers?.authorization ?? '');
  const m = /^Bearer\s+(\S+)$/i.exec(h);
  return m ? m[1] : '';
}

/**
 * @param {{ uploadKey: string, authUrl: string, anonKey: string,
 *           perHour?: number, cacheMs?: number, fetchImpl?: typeof fetch,
 *           now?: () => number }} o
 */
function makeAuth(o) {
  const perHour = o.perHour ?? 120;
  const cacheMs = o.cacheMs ?? 5 * 60 * 1000;
  const doFetch = o.fetchImpl ?? fetch;
  const now = o.now ?? Date.now;
  const authUrl = String(o.authUrl || '').replace(/\/+$/, '');
  /** sha256(token) -> { uid, until } */
  const tokens = new Map();
  /** uid -> timestamps of uploads in the last hour */
  const usage = new Map();

  async function userFor(token) {
    const k = crypto.createHash('sha256').update(token).digest('hex');
    const hit = tokens.get(k);
    if (hit && hit.until > now()) return hit.uid;
    if (!authUrl || !o.anonKey) return null;
    let r;
    try {
      r = await doFetch(`${authUrl}/auth/v1/user`, {
        headers: { apikey: o.anonKey, Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      return null;
    }
    if (!r.ok) return null;
    const j = await r.json().catch(() => null);
    const uid = j && typeof j.id === 'string' ? j.id : null;
    if (!uid) return null;
    if (tokens.size > 5000) tokens.clear();
    tokens.set(k, { uid, until: now() + cacheMs });
    return uid;
  }

  function spend(uid) {
    const cut = now() - 3600 * 1000;
    const list = (usage.get(uid) ?? []).filter((t) => t > cut);
    if (list.length >= perHour) {
      usage.set(uid, list);
      return false;
    }
    list.push(now());
    usage.set(uid, list);
    return true;
  }

  /** Express middleware: runs BEFORE the body is parsed. */
  return async function requireUploader(req, res, next) {
    if (safeEqual(req.query?.key, o.uploadKey)) return next();
    const token = bearerOf(req);
    if (!token) return res.status(401).json({ error: 'sign in required' });
    const uid = await userFor(token);
    if (!uid) return res.status(401).json({ error: 'sign in again' });
    if (!spend(uid)) return res.status(429).json({ error: 'too many photo uploads this hour, try again later' });
    req.uploaderId = uid;
    return next();
  };
}

module.exports = { makeAuth, safeEqual, bearerOf };

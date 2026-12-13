/**
 * Ephemeral TikTok photo host.
 *
 * Why this exists: TikTok's API won't take photo bytes directly — it pulls
 * them from a public URL on a domain YOU own and verified. The app (and the
 * cloud worker) POST each photo here; this replies with a public URL; TikTok
 * fetches it within minutes; the file self-destructs after TTL_HOURS.
 *
 * Contract (matches the app's uploadTikTokPhoto + worker hostPhoto):
 *   POST /upload  (multipart field "file") → 200 { "url": "https://host/f/<name>" }
 *     auth: ?key=UPLOAD_KEY (the worker, server side) OR
 *           Authorization: Bearer <Supabase access token> (the app's user)
 *   GET  /f/<name>           → the bytes with the stored content type
 *   GET  /healthz            → 200 { "ok": true }
 *
 * Security: every upload is authenticated (auth.js). The shared UPLOAD_KEY
 * stays on the server for the worker; the app proves who is signed in
 * instead, so no secret ships inside the mobile app.
 *
 * Storage: local disk (DATA_DIR). No database — expiry is derived from file
 * mtime, so even a crashed-then-restarted process converges on the next sweep.
 */
'use strict';

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const { makeAuth } = require('./auth');

// Optional: only needed to convert PNG/HEIC/etc → JPEG. If the native binary
// is missing the service still runs, passing JPEG/WEBP through untouched.
let sharp = null;
try {
  sharp = require('sharp');
} catch {
  sharp = null;
}

const PORT = Number(process.env.PORT || 3000);
const UPLOAD_KEY = String(process.env.UPLOAD_KEY || '');
// Signed-in app users are verified against Supabase Auth (see auth.js).
const SUPABASE_AUTH_URL = String(process.env.SUPABASE_AUTH_URL || 'http://api-gw:8000');
const SUPABASE_ANON_KEY = String(process.env.SUPABASE_ANON_KEY || '');
const UPLOADS_PER_HOUR = Number(process.env.UPLOADS_PER_HOUR || 120);
const TTL_HOURS = Number(process.env.TTL_HOURS || 24);
const BASE_URL = String(process.env.BASE_URL || '').replace(/\/+$/, '');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const MAX_BYTES = 10 * 1024 * 1024; // comfortably under TikTok's 20 MB per-photo cap
// TikTok's photo limit is called "1080p", and it is a box, not a single side:
// long side ≤ 1920 AND short side ≤ 1080, honouring orientation, with at least
// 360 px on each side. A square 1920×1920 or a 1920×1200 canvas is rejected
// with picture_size_check_failed even though its longest side is 1920, so the
// box has to follow the image's orientation.
const TT_MAX_LONG = 1920;
const TT_MAX_SHORT = 1080;
const TT_MIN_SIDE = 360;
const TT_ABS_MAX = 4096; // documented absolute cap; never exceed it

if (!UPLOAD_KEY) {
  console.error('FATAL: UPLOAD_KEY env is required (refusing to run an open relay).');
  process.exit(1);
}
if (!BASE_URL) {
  console.error('FATAL: BASE_URL env is required (the public https origin, no trailing slash).');
  process.exit(1);
}
fs.mkdirSync(DATA_DIR, { recursive: true });

const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);
const MIME_FOR = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' };

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES, files: 1 },
});

const app = express();
app.disable('x-powered-by');

function safeName(ext) {
  const safeExt = IMAGE_EXT.has(String(ext || '').toLowerCase()) ? String(ext).toLowerCase() : '.jpg';
  return `${Date.now().toString(36)}${crypto.randomBytes(8).toString('hex')}${safeExt}`;
}

/** Identify by magic bytes — the client always claims image/jpeg, so never trust that. */
function sniff(buf) {
  if (!buf || buf.length < 12) return 'unknown';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (buf.toString('ascii', 0, 3) === 'GIF') return 'gif';
  if (buf.toString('ascii', 4, 8) === 'ftyp' && /heic|heix|hevc|mif1|msf1|heif|avif/.test(buf.toString('ascii', 8, 16))) return 'heic';
  return 'unknown';
}

/** Best-effort width/height without sharp (JPEG/PNG) — lets us fail loudly when
 *  sharp is missing instead of silently serving a file TikTok will reject. */
function dims(buf) {
  if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50) {
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  }
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i += 1;
        continue;
      }
      const marker = buf[i + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      const len = buf.readUInt16BE(i + 2);
      const isSOF = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isSOF) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
      i += 2 + len;
    }
  }
  return { w: 0, h: 0 };
}

/**
 * The output size that fits TikTok's 1080p box for this orientation. A normal
 * photo is only ever downscaled; the sole upscale is an image whose short side
 * is under TikTok's 360 px floor.
 */
function ttTarget(w, h) {
  const landscape = w >= h;
  const boxW = landscape ? TT_MAX_LONG : TT_MAX_SHORT;
  const boxH = landscape ? TT_MAX_SHORT : TT_MAX_LONG;
  let scale = Math.min(1, boxW / w, boxH / h);
  const short = Math.min(w, h);
  if (short * scale < TT_MIN_SIDE) scale = TT_MIN_SIDE / short;
  const long = Math.max(w, h) * scale;
  if (long > TT_ABS_MAX) scale *= TT_ABS_MAX / long;
  return { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)), scale };
}

/**
 * TikTok photo posts accept only JPEG/WEBP inside its 1080p box (long side
 * ≤1920, short side ≤1080, at least 360 on both) and 20 MB. Normalize every
 * upload here, once, so app and worker both benefit: apply EXIF rotation, fit
 * the orientation-aware box, emit JPEG.
 * Returns { buf, ext, mime, note }.
 */
async function normalize(buf) {
  const kind = sniff(buf);
  if (kind === 'unknown') {
    const e = new Error('unsupported image — send JPG, PNG, WEBP, GIF or HEIC');
    e.status = 415;
    throw e;
  }
  if (!sharp) {
    // sharp is required to resize; without it, oversized photos would be
    // silently served and rejected by TikTok with picture_size_check_failed.
    if (kind === 'jpeg' || kind === 'webp') {
      const d = dims(buf);
      const max = Math.max(d.w, d.h);
      const min = Math.min(d.w, d.h);
      if (max > TT_MAX_LONG || min > TT_MAX_SHORT || min < TT_MIN_SIDE) {
        const e = new Error(
          `photo is ${d.w}x${d.h}, outside TikTok's 1080p box (long side ≤${TT_MAX_LONG}, short side ≤${TT_MAX_SHORT}, at least ${TT_MIN_SIDE} on both), and this host build has no sharp — redeploy so sharp installs.`,
        );
        e.status = 500;
        throw e;
      }
      if (kind === 'jpeg') return { buf, ext: '.jpg', mime: 'image/jpeg', note: 'jpeg' };
      return { buf, ext: '.webp', mime: 'image/webp', note: 'webp' };
    }
    const e = new Error(`host cannot accept ${kind} without sharp installed — send JPEG/WEBP or add the sharp dependency`);
    e.status = 415;
    throw e;
  }
  try {
    const meta = await sharp(buf, { failOn: 'none' }).metadata();
    const rawW = meta.width || 0;
    const rawH = meta.height || 0;
    // metadata() reports stored dimensions; EXIF 5–8 rotate the image 90°.
    const swap = (meta.orientation || 1) >= 5;
    const w = swap ? rawH : rawW;
    const h = swap ? rawW : rawH;
    const target = ttTarget(w, h);
    let img = sharp(buf, { failOn: 'none' }).rotate(); // apply EXIF orientation before we drop it
    if (target.scale !== 1) img = img.resize({ width: target.w, height: target.h, fit: 'inside' });
    const { data, info } = await img
      .flatten({ background: '#ffffff' }) // JPEG has no alpha; don't let transparency go black
      .jpeg({ quality: 90, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
    return { buf: data, ext: '.jpg', mime: 'image/jpeg', note: `${kind}(${w}x${h}->${info.width}x${info.height})` };
  } catch {
    const e = new Error(`could not convert ${kind} image to JPEG`);
    e.status = 415;
    throw e;
  }
}

/** Delete files older than the TTL. Returns counts for the log line. */
function sweep() {
  const cutoff = Date.now() - TTL_HOURS * 3600 * 1000;
  let gone = 0;
  let kept = 0;
  let entries = [];
  try {
    entries = fs.readdirSync(DATA_DIR, { withFileTypes: true });
  } catch {
    return { gone, kept };
  }
  for (const e of entries) {
    if (!e.isFile()) continue;
    const full = path.join(DATA_DIR, e.name);
    let stat = null;
    try {
      stat = fs.statSync(full);
    } catch {
      continue;
    }
    if (stat.mtimeMs < cutoff) {
      try {
        fs.unlinkSync(full);
        gone += 1;
      } catch {}
    } else {
      kept += 1;
    }
  }
  return { gone, kept };
}

app.get('/healthz', (_req, res) => res.json({ ok: true }));

// Files must stay fetchable by TikTok's crawler, but must never be indexed
// if a URL leaks — deny crawlers at robots.txt and tag every file noindex.
app.get('/robots.txt', (_req, res) => {
  res.type('text/plain').send('User-agent: *\nDisallow: /\n');
});

if (!SUPABASE_ANON_KEY) {
  console.warn('tiktok-photo-host: SUPABASE_ANON_KEY unset, only ?key= uploads (the worker) are accepted.');
}
const requireUploader = makeAuth({
  uploadKey: UPLOAD_KEY,
  authUrl: SUPABASE_AUTH_URL,
  anonKey: SUPABASE_ANON_KEY,
  perHour: UPLOADS_PER_HOUR,
});

// Auth runs before multer, so an unauthenticated request never gets its
// body buffered into memory.
app.post('/upload', requireUploader, upload.single('file'), async (req, res) => {
  if (!req.file || !req.file.buffer || req.file.buffer.length === 0) {
    return res.status(400).json({ error: 'field "file" is required' });
  }
  let norm;
  try {
    norm = await normalize(req.file.buffer);
  } catch (e) {
    return res.status(e.status || 415).json({ error: e.message });
  }
  const name = safeName(norm.ext);
  try {
    fs.writeFileSync(path.join(DATA_DIR, name), norm.buf);
  } catch {
    return res.status(500).json({ error: 'store failed' });
  }
  // Expire roughly on schedule even with zero traffic until then.
  setTimeout(() => {
    fs.unlink(path.join(DATA_DIR, name), () => {});
  }, TTL_HOURS * 3600 * 1000).unref();
  console.log(`tiktok-photo-host: stored ${norm.note} (${norm.buf.length}b)`);
  res.json({ url: `${BASE_URL}/f/${name}` });
});

app.get('/f/:name', (req, res) => {
  const name = String(req.params.name || '');
  if (!/^[a-z0-9]{4,64}\.(jpg|jpeg|png|webp|gif)$/i.test(name)) {
    return res.status(400).end();
  }
  // path.resolve normalizes separators, so the guard holds on Windows too.
  const full = path.resolve(DATA_DIR, name);
  const root = path.resolve(DATA_DIR);
  // No path traversal: resolved path must stay inside DATA_DIR.
  if (full !== path.join(root, name) || !full.startsWith(root + path.sep)) return res.status(400).end();
  fs.stat(full, (err, stat) => {
    if (err || !stat.isFile()) return res.status(404).end();
    if (Date.now() - stat.mtimeMs > TTL_HOURS * 3600 * 1000) {
      fs.unlink(full, () => {});
      return res.status(410).end();
    }
    const ext = path.extname(name).toLowerCase();
    res.setHeader('Content-Type', MIME_FOR[ext] || 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
    fs.createReadStream(full).pipe(res);
  });
});

// Multer size errors (and friends) as JSON, not an HTML stack.
app.use((err, _req, res, _next) => {
  if (err && err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: 'file over 10 MB' });
  }
  return res.status(400).json({ error: 'upload failed' });
});

const first = sweep();
console.log(`tiktok-photo-host: data=${DATA_DIR} ttl=${TTL_HOURS}h kept=${first.kept} swept=${first.gone}`);
console.log(`tiktok-photo-host: sharp=${sharp ? 'ok' : 'MISSING (oversized photos will be rejected)'}`);
setInterval(() => {
  const r = sweep();
  if (r.gone > 0) console.log(`tiktok-photo-host: sweep swept=${r.gone} kept=${r.kept}`);
}, 60 * 60 * 1000).unref();

app.listen(PORT, () => console.log(`tiktok-photo-host listening on :${PORT}`));

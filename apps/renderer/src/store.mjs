/**
 * Database + storage access for the renderer, through your Supabase API with
 * the service role key (the same key the worker uses). Rendered cards go to
 * the public `blog-media` bucket under designs/ and are deleted after a day.
 */
import fs from 'node:fs/promises';

const BASE = (process.env.RENDERER_SUPABASE_URL || process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const PUBLIC = (process.env.SUPABASE_PUBLIC_URL || BASE).replace(/\/+$/, '');
const KEY = process.env.SERVICE_ROLE_KEY || '';
const BUCKET = 'blog-media';

if (!BASE || !KEY) {
  console.error('[renderer] set RENDERER_SUPABASE_URL (or SUPABASE_URL) and SERVICE_ROLE_KEY');
  process.exit(1);
}

const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };

export async function rest(path, init = {}) {
  const r = await fetch(`${BASE}/rest/v1/${path}`, {
    ...init,
    headers: { ...H, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(30_000),
  });
  if (!r.ok) throw new Error(`rest ${path.split('?')[0]} ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}

/** Upload a local file (overwriting) and return its public URL. */
export async function upload(localPath, objectPath, contentType) {
  const bytes = await fs.readFile(localPath);
  const r = await fetch(`${BASE}/storage/v1/object/${BUCKET}/${objectPath}`, {
    method: 'POST',
    headers: { ...H, 'Content-Type': contentType, 'x-upsert': 'true', 'Cache-Control': 'max-age=3600' },
    body: bytes,
    signal: AbortSignal.timeout(120_000),
  });
  if (!r.ok) throw new Error(`upload ${objectPath} ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return `${PUBLIC}/storage/v1/object/public/${BUCKET}/${objectPath}`;
}

/** Delete objects (paths inside the bucket). Missing files are not an error. */
export async function removeObjects(objectPaths) {
  if (!objectPaths.length) return;
  const r = await fetch(`${BASE}/storage/v1/object/${BUCKET}`, {
    method: 'DELETE',
    headers: { ...H, 'Content-Type': 'application/json' },
    body: JSON.stringify({ prefixes: objectPaths }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!r.ok) throw new Error(`remove ${objectPaths.length} files ${r.status}: ${(await r.text()).slice(0, 200)}`);
}

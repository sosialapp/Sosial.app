import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

vi.mock('sharp', () => ({ default: () => ({}) }));
vi.mock('./logger', () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), err: vi.fn() }));

import { filePlaces } from './cleanupFiles.js';
import { initDb } from './db.js';
import { dispatch } from './dispatch.js';

// One small local server plays the database, Supabase Storage and the media
// store, so the real S3 client and the real requests are tested.
const GONE = '11111111-1111-4111-8111-111111111111';
const ALIVE = '22222222-2222-4222-8222-222222222222';
const PAGE = 3;
let store: Set<string>;
let buckets: Record<string, Set<string>>;
let assets: Record<string, unknown>[];
let failDelete = false;
let failCheck = false;
let server: Server;

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const u = new URL(req.url ?? '/', 'http://x');
      const path = decodeURIComponent(u.pathname);
      const json = (v: unknown, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
      if (path === '/rest/v1/media_assets') {
        if (req.method === 'DELETE') assets = [];
        return json(assets);
      }
      if (path.startsWith('/rest/v1/')) {
        if (failCheck) return json({ message: 'down' }, 500);
        return json(u.searchParams.get('id') === `eq.${ALIVE}` ? [{ id: ALIVE }] : []);
      }
      if (path.startsWith('/storage/v1/object/list/')) {
        const names = [...(buckets[path.split('/').pop()!] ?? [])];
        const at = `${JSON.parse(body).prefix}/`;
        const level = new Map<string, string | null>();
        for (const n of names.filter((x) => x.startsWith(at))) {
          const [first, ...rest] = n.slice(at.length).split('/');
          level.set(first, rest.length ? null : 'id');
        }
        return json([...level].map(([name, id]) => ({ name, id })));
      }
      if (path.startsWith('/storage/v1/object/')) {
        for (const p of JSON.parse(body).prefixes) buckets[path.split('/').pop()!]?.delete(p);
        return json([]);
      }
      if (path.startsWith('/media/')) {
        const key = path.slice('/media/'.length);
        if (req.method === 'DELETE') {
          if (failDelete) { res.writeHead(403); return res.end(); }
          store.delete(key);
          res.writeHead(204);
          return res.end();
        }
        const keys = [...store].filter((k) => k.startsWith(u.searchParams.get('prefix')!)).slice(0, PAGE);
        res.writeHead(200, { 'content-type': 'application/xml' });
        return res.end(`<?xml version="1.0"?><ListBucketResult>${keys.map((k) => `<Contents><Key>${k}</Key><Size>1</Size></Contents>`).join('')}</ListBucketResult>`);
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  Object.assign(process.env, {
    WORKER_SUPABASE_URL: url, WORKER_SERVICE_ROLE_KEY: 'test', S3_ENDPOINT: url, S3_BUCKET: 'media',
    S3_ACCESS_KEY_ID: 'test', S3_SECRET_ACCESS_KEY: 'test', STORAGE_BACKEND: 'r2', MEDIA_ENV: 'prod',
  });
  initDb();
});
afterAll(() => server.close());

const filesOf = (id: string) => [
  ...[1, 2, 3, 4, 5, 6, 7].map((n) => `post-media/prod/${id}/m${n}/clip.mp4`),
  `post-media/prod/${id}/m1/thumb-clip.jpg`,
  `post-media/api-temp/${id}/a/photo.png`,
  `post-media/${id}/old/photo.png`,
  `link-files/prod/${id}/f/guide.pdf`,
];
beforeEach(() => {
  failDelete = false;
  failCheck = false;
  assets = [];
  store = new Set([...filesOf(GONE), ...filesOf(ALIVE), 'blog-media/covers/a.png', 'post-media/converted/x.jpg']);
  buckets = {
    'post-media': new Set([`${GONE}/p/1.png`, `${ALIVE}/p/1.png`]),
    avatars: new Set([`${GONE}/pfp.jpg`, `${ALIVE}/pfp.jpg`, `teams/${GONE}/pfp.jpg`, `teams/${ALIVE}/pfp.jpg`]),
    'report-media': new Set([`${GONE}/shot.png`, `${ALIVE}/shot.png`]),
    'channel-avatars': new Set([`${GONE}.jpg`, `${ALIVE}.jpg`]),
  };
});
const run = (owner: string, id: string) =>
  dispatch({ id: 5, kind: 'cleanup_files', payload: { owner, id }, attempts: 1, max_attempts: 5 } as any);

it('a deleted workspace loses every file, page after page, and nobody else does', async () => {
  await run('workspace', GONE);
  expect([...store].sort()).toEqual([...filesOf(ALIVE), 'blog-media/covers/a.png', 'post-media/converted/x.jpg'].sort());
  expect([...buckets['post-media']]).toEqual([`${ALIVE}/p/1.png`]);
  expect([...buckets.avatars]).toEqual([`${GONE}/pfp.jpg`, `${ALIVE}/pfp.jpg`, `teams/${ALIVE}/pfp.jpg`]);
});

it('a deleted account loses its picture and support attachments', async () => {
  await run('user', GONE);
  expect([...buckets.avatars]).not.toContain(`${GONE}/pfp.jpg`);
  expect([...buckets.avatars]).toContain(`${ALIVE}/pfp.jpg`);
  expect([...buckets['report-media']]).toEqual([`${ALIVE}/shot.png`]);
  expect(store.size).toBe(24);
});

it('a deleted channel loses its picture', async () => {
  await run('channel', GONE);
  expect([...buckets['channel-avatars']]).toEqual([`${ALIVE}.jpg`]);
});

it('touches nothing while the owner exists, or when that can not be checked', async () => {
  for (const owner of ['workspace', 'user', 'channel']) await run(owner, ALIVE);
  failCheck = true;
  await expect(run('workspace', GONE)).rejects.toThrow();
  expect(store.size).toBe(24);
  expect(buckets.avatars.size).toBe(4);
  expect(buckets['channel-avatars'].size).toBe(2);
});

it('refuses anything that is not one exact id', async () => {
  for (const id of ['', 'prod', '../x', `${GONE}/`, `${GONE}%`]) await expect(run('workspace', id)).rejects.toThrow('not an id');
  await expect(run('constructor', GONE)).rejects.toThrow('unknown file owner');
  expect(store.size).toBe(24);
  for (const p of filePlaces('workspace', GONE, 'prod').store) expect(p.endsWith(`/${GONE}/`)).toBe(true);
});

it('fails, so the job is tried again, when the store refuses', async () => {
  failDelete = true;
  await expect(run('workspace', GONE)).rejects.toThrow();
});

it('removing one photo or video also removes its thumbnail', async () => {
  assets = [{ id: 'm1', storage_path: `prod/${ALIVE}/m1/clip.mp4`, thumb_path: `prod/${ALIVE}/m1/thumb-clip.jpg`, status: 'ready' }];
  await dispatch({ id: 6, kind: 'cleanup_media', payload: { media_id: 'm1' }, attempts: 1, max_attempts: 5 } as any);
  expect([...store].filter((k) => k.includes(`${ALIVE}/m1/`))).toEqual([]);
  expect(store.size).toBe(22);
});

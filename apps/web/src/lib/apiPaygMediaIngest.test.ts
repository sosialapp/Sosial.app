import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
// No DNS in tests: the example hosts don't resolve, so keep only the
// no-lookup part of the public-host check (IP literals, local names).
vi.mock('@/lib/publicHost', async () => {
  const real = await vi.importActual<typeof import('./publicHost')>('./publicHost');
  return { ...real, publicHostProblem: async (h: string) => (real.isPrivateHostname(h) ? 'points at a private address' : null) };
});

import { ingestRemoteMedia } from './apiPaygMediaIngest';

function setS3Env() {
  process.env.S3_ENDPOINT = 'https://s3.example.com';
  process.env.S3_ACCESS_KEY_ID = 'key';
  process.env.S3_SECRET_ACCESS_KEY = 'secret';
  process.env.S3_REGION = 'auto';
  process.env.S3_BUCKET = 'mybucket';
  process.env.MEDIA_ENV = 'prod';
}

function fakeAdmin(
  inserts: Record<string, unknown>[],
  quota: { used: number; limit: number | null } = { used: 1000, limit: null },
) {
  return {
    from: (table: string) => ({
      insert: async (row: Record<string, unknown>) => {
        if (table === 'media_assets') inserts.push(row);
        return { error: null };
      },
    }),
    rpc: async (name: string) => {
      if (name === 'workspace_storage_used') return { data: quota.used, error: null };
      if (name === 'workspace_storage_limit') return { data: quota.limit, error: null };
      return { data: null, error: null };
    },
  } as never;
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.S3_ENDPOINT;
  delete process.env.S3_ACCESS_KEY_ID;
  delete process.env.S3_SECRET_ACCESS_KEY;
  delete process.env.S3_REGION;
  delete process.env.S3_BUCKET;
  delete process.env.MEDIA_ENV;
});

describe('PAYG remote media ingest', () => {
  it('streams a declared small video with one PUT and creates the asset row', async () => {
    setS3Env();
    const calls: { url: string; method: string }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input);
      calls.push({ url, method: init.method ?? 'GET' });
      if (url === 'https://cdn.example.com/clip.mp4') {
        return new Response(new Uint8Array(100), {
          status: 200,
          headers: { 'content-type': 'video/mp4', 'content-length': '100' },
        });
      }
      if (url.startsWith('https://s3.example.com/') && init.method === 'PUT') {
        return new Response(null, { status: 200, headers: { etag: '"etag1"' } });
      }
      return new Response('unexpected', { status: 500 });
    }));
    const inserts: Record<string, unknown>[] = [];
    const out = await ingestRemoteMedia(fakeAdmin(inserts), {
      url: 'https://cdn.example.com/clip.mp4',
      workspaceId: 'ws1',
      userId: 'u1',
      maxVideoBytes: 5 * 1024 * 1024 * 1024,
      expectedType: 'video',
      label: 'mediaItems[0]',
    });
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.kind).toBe('video');
      expect(out.byteSize).toBe(100);
    }
    expect(calls.some((c) => c.method === 'PUT' && c.url.includes('/mybucket/post-media/prod/ws1/'))).toBe(true);
    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toMatchObject({
      workspace_id: 'ws1',
      uploaded_by: 'u1',
      kind: 'video',
      mime_type: 'video/mp4',
      byte_size: 100,
      status: 'ready',
      storage_backend: 'r2',
    });
  });

  it('uses multipart when content-length is missing', async () => {
    setS3Env();
    const methods: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input);
      const method = init.method ?? 'GET';
      methods.push(`${method} ${url}`);
      if (url === 'https://cdn.example.com/photo.jpg') {
        return new Response(new Uint8Array(1024), { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }
      if (method === 'POST' && url.includes('uploads')) {
        return new Response('<InitiateMultipartUploadResult><UploadId>up1</UploadId></InitiateMultipartUploadResult>', { status: 200 });
      }
      if (method === 'PUT' && url.includes('partNumber=1') && url.includes('uploadId=up1')) {
        return new Response(null, { status: 200, headers: { etag: '"part1"' } });
      }
      if (method === 'POST' && url.includes('uploadId=up1')) {
        return new Response('<CompleteMultipartUploadResult/>', { status: 200 });
      }
      return new Response('unexpected', { status: 500 });
    }));
    const inserts: Record<string, unknown>[] = [];
    const out = await ingestRemoteMedia(fakeAdmin(inserts), {
      url: 'https://cdn.example.com/photo.jpg',
      workspaceId: 'ws1',
      userId: 'u1',
      maxImageBytes: 10 * 1024 * 1024,
      expectedType: 'image',
      label: 'mediaItems[0]',
    });
    expect(out.ok).toBe(true);
    expect(methods.some((m) => m.startsWith('POST ') && m.includes('uploads'))).toBe(true);
    expect(methods.some((m) => m.startsWith('PUT ') && m.includes('partNumber=1'))).toBe(true);
    expect(methods.some((m) => m.startsWith('POST ') && m.includes('uploadId=up1'))).toBe(true);
    expect(inserts[0]).toMatchObject({ kind: 'image', byte_size: 1024, status: 'ready' });
  });

  it('rejects oversized media before touching storage', async () => {
    setS3Env();
    const methods: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_input: string | URL, init: RequestInit = {}) => {
      methods.push(init.method ?? 'GET');
      return new Response(new Uint8Array(10), {
        status: 200,
        headers: { 'content-type': 'video/mp4', 'content-length': String(600 * 1024 * 1024) },
      });
    }));
    const out = await ingestRemoteMedia(fakeAdmin([]), {
      url: 'https://cdn.example.com/big.mp4',
      workspaceId: 'ws1',
      userId: 'u1',
      maxVideoBytes: 512 * 1024 * 1024,
      expectedType: 'video',
      label: 'mediaItems[0]',
    });
    expect(out).toEqual({ ok: false, error: 'Media file is larger than 512 MB.' });
    expect(methods).toEqual(['GET']);
  });

  it('times out a stalled media download', async () => {
    setS3Env();
    vi.stubGlobal('fetch', vi.fn((_input: string | URL, init: RequestInit = {}) => new Promise<Response>((_, reject) => {
      init.signal?.addEventListener('abort', () => {
        reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
      });
    })));
    const out = await ingestRemoteMedia(fakeAdmin([]), {
      url: 'https://cdn.example.com/slow.mp4',
      workspaceId: 'ws1',
      userId: 'u1',
      timeoutMs: 20,
      label: 'media_urls[0]',
    });
    expect(out).toEqual({ ok: false, error: 'Media download timed out.' });
  });

  it('enforces the workspace storage quota when the plan is finite', async () => {
    setS3Env();
    const methods: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_input: string | URL, init: RequestInit = {}) => {
      methods.push(init.method ?? 'GET');
      return new Response(new Uint8Array(10), {
        status: 200,
        headers: { 'content-type': 'video/mp4', 'content-length': '5000' },
      });
    }));
    const out = await ingestRemoteMedia(fakeAdmin([], { used: 9000, limit: 10000 }), {
      url: 'https://cdn.example.com/clip.mp4',
      workspaceId: 'ws1',
      userId: 'u1',
      label: 'media_urls[0]',
    });
    expect(out).toEqual({ ok: false, error: 'Not enough storage left on this plan.' });
    expect(methods).toEqual(['GET']);
  });

  it('rejects private URLs', async () => {
    setS3Env();
    vi.stubGlobal('fetch', vi.fn());
    const out = await ingestRemoteMedia(fakeAdmin([]), {
      url: 'https://127.0.0.1/clip.mp4',
      workspaceId: 'ws1',
      userId: 'u1',
      maxVideoBytes: 5 * 1024 * 1024 * 1024,
      label: 'mediaItems[0]',
    });
    expect(out).toEqual({ ok: false, error: 'Media URL points at a private address.' });
  });
});

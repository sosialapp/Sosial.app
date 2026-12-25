import { afterEach, describe, expect, it, vi } from 'vitest';
import { createVideoPin, s3Reason } from './pinterest.js';

afterEach(() => vi.unstubAllGlobals());

describe('Pinterest video upload', () => {
  it('POSTs the bytes to the S3 upload URL as a multipart form, file last', async () => {
    const calls: { url: string; method: string; body: unknown }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({ url, method: init.method ?? 'GET', body: init.body });
      if (url.endsWith('/media') && init.method === 'POST') {
        return Response.json({ media_id: 'm1', upload_url: 'https://s3.example/upload', upload_parameters: { key: 'k', policy: 'p' } });
      }
      if (url === 'https://s3.example/upload') return new Response(null, { status: 204 });
      if (url.includes('/media/m1')) return Response.json({ status: 'succeeded' });
      if (url.endsWith('/pins')) return Response.json({ id: 'pin1' });
      return new Response('unexpected', { status: 500 });
    }));
    const id = await createVideoPin('board1', 'tok', 'Title', 'Desc', Buffer.from('video'), 'video/mp4');
    expect(id).toBe('pin1');
    const pin = calls.find((c) => c.url.endsWith('/pins'))!;
    expect(JSON.parse(String(pin.body)).media_source).toEqual({ source_type: 'video_id', media_id: 'm1', cover_image_key_frame_time: 1 });
    const up = calls.find((c) => c.url === 'https://s3.example/upload')!;
    expect(up.method).toBe('POST');
    const form = up.body as FormData;
    expect([...form.keys()]).toEqual(['key', 'policy', 'file']);
  });

  it('reports the S3 reason when the bytes are refused', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
      if (url.endsWith('/media') && init.method === 'POST') {
        return Response.json({ media_id: 'm1', upload_url: 'https://s3.example/upload', upload_parameters: {} });
      }
      return new Response('<Error><Code>EntityTooLarge</Code><Message>Your proposed upload exceeds the maximum allowed size</Message></Error>', { status: 400 });
    }));
    await expect(createVideoPin('b', 't', 'T', 'D', Buffer.from('v'), 'video/mp4')).rejects.toThrow(/bytes rejected \(400, EntityTooLarge: Your proposed upload/);
  });

  it('asks to reconnect when the login lacks a permission, instead of renewing it', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
      if (url.endsWith('/media') && init.method === 'POST') {
        return Response.json({ media_id: 'm1', upload_url: 'https://s3.example/upload', upload_parameters: {} });
      }
      if (url === 'https://s3.example/upload') return new Response(null, { status: 204 });
      if (url.includes('/media/m1')) return Response.json({ status: 'succeeded' });
      return Response.json({ code: 3, message: "Your token does not have sufficient permissions to perform this operation. Missing: ['boards:write']" }, { status: 401 });
    }));
    const err = await createVideoPin('b', 't', 'T', 'D', Buffer.from('v'), 'video/mp4').catch((e: Error) => e.message);
    expect(err).toMatch(/reconnect Pinterest to approve it/);
    // "session expired" would trigger a renewal, which cannot add a permission.
    expect(err).not.toMatch(/session expired/i);
  });

  it('s3Reason tolerates empty and non-XML bodies', () => {
    expect(s3Reason('')).toBe('');
    expect(s3Reason('nope')).toBe('');
    expect(s3Reason('<Code>AccessDenied</Code>')).toBe('AccessDenied');
  });
});

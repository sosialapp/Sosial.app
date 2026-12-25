import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./db', () => ({ readSecret: async () => '1:own' }));
vi.mock('./rest', () => ({ storageSign: async (_b: string, p: string) => p, storageDownload: async () => Buffer.from('x') }));

import { publishTelegramTarget } from './telegram';

const realFetch = globalThis.fetch;
let calls: { token: string; method: string; body: any }[] = [];

beforeEach(() => {
  calls = [];
  globalThis.fetch = vi.fn(async (url: any, init: any) => {
    const [, token, method] = String(url).match(/\/bot([^/]+)\/(\w+)/) ?? [];
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : Object.fromEntries(init.body.entries());
    calls.push({ token, method, body });
    const result = method === 'sendMediaGroup' ? [{ message_id: 5 }, { message_id: 6 }] : { message_id: 5 };
    return new Response(JSON.stringify({ ok: true, result }));
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const post = (caption: string, options: any = {}, media: any[] = []) => ({
  target: { id: 't', provider: 'telegram', caption, options, status: 'publishing' },
  post: { id: 'p', title: '', body: '' }, media,
  channel: { id: 'c1', external_id: '-1001', instance_url: null, metadata: { username: 'news' } },
  secrets: { access_secret_id: 's', refresh_secret_id: null, expires_at: null },
}) as any;
const img = (mime = 'image/jpeg', position = 0) => ({ storage_path: 'a', kind: 'image', mime_type: mime, position });

describe('publishing to Telegram', () => {
  it('passes the parse mode and switches, and keeps long text whole', async () => {
    const long = 'a'.repeat(3000);
    await publishTelegramTarget(post(long, { tgParseMode: 'HTML', tgSilent: true, tgProtect: true, tgNoPreview: true }));
    expect(calls[0]).toMatchObject({
      token: '1:own', method: 'sendMessage',
      body: { text: long, parse_mode: 'HTML', disable_notification: true, protect_content: true, link_preview_options: { is_disabled: true } },
    });
  });

  it('sends plain posts as before, with captions cut at 1024', async () => {
    await publishTelegramTarget(post('hi'));
    expect(calls[0].body).toEqual({ chat_id: '-1001', text: 'hi', link_preview_options: { is_disabled: false } });
    await publishTelegramTarget(post('b'.repeat(2000), {}, [img()]));
    expect(calls[1].method).toBe('sendPhoto');
    expect(calls[1].body.caption).toHaveLength(1024);
    expect(calls[1].body.parse_mode).toBeUndefined();
  });

  it('sends a GIF as an animation and remembers every album message', async () => {
    await publishTelegramTarget(post('x', {}, [img('image/gif')]));
    expect(calls[0].method).toBe('sendAnimation');
    expect(calls[0].body.animation).toBeTruthy();
    const r = await publishTelegramTarget(post('x', { tgParseMode: 'HTML', tgSilent: true }, [img(), img('image/png', 1)]));
    expect(r).toEqual({ remoteId: '5,6', remoteUrl: 'https://t.me/news/5' });
    expect(JSON.parse(calls[1].body.media)[0]).toMatchObject({ caption: 'x', parse_mode: 'HTML' });
    expect(calls[1].body.disable_notification).toBe('true');
  });
});

describe('documents, topics and default HTML', () => {
  const doc = (name: string, position = 0) => ({ storage_path: `prod/w/id/${name}`, kind: 'document', mime_type: 'application/pdf', position });

  it('sends a document under its own name, and several as one album', async () => {
    await publishTelegramTarget(post('Report', { tgThreadId: 12 }, [doc('report.pdf')]));
    expect(calls[0]).toMatchObject({ method: 'sendDocument', body: { caption: 'Report', message_thread_id: '12' } });
    expect(calls[0].body.document.name).toBe('report.pdf');
    await publishTelegramTarget(post('x', {}, [doc('a.pdf'), doc('b.pdf', 1)]));
    expect(JSON.parse(calls[1].body.media).map((m: any) => m.type)).toEqual(['document', 'document']);
    await expect(publishTelegramTarget(post('x', {}, [doc('a.pdf'), img('image/jpeg', 1)]))).rejects.toThrow(/mix/);
  });

  it('posts into a topic, and leaves the id out for General', async () => {
    await publishTelegramTarget(post('hi', { tgThreadId: 12 }));
    expect(calls[0].body.message_thread_id).toBe(12);
    await publishTelegramTarget(post('hi', { tgThreadId: 1 }));
    expect(calls[1].body).not.toHaveProperty('message_thread_id');
  });

  it.each([[[]], [[img()]], [[img(), img('image/png', 1)]]])('sends text that is no HTML as written, once', async (media) => {
    const ok = globalThis.fetch;
    let refuse = true;
    globalThis.fetch = vi.fn(async (u: any, i: any) => {
      const r = await ok(u, i);
      if (!refuse) return r;
      refuse = false;
      return new Response(JSON.stringify({ ok: false, description: "Bad Request: can't parse entities: Unsupported start tag" }));
    }) as typeof fetch;
    await publishTelegramTarget(post('5 <6', { tgParseMode: 'HTML', tgParseAuto: true }, media));
    expect(calls).toHaveLength(2);
    expect(JSON.stringify(calls[1].body)).not.toContain('parse_mode');
    refuse = true;
    await expect(publishTelegramTarget(post('5 <6', { tgParseMode: 'HTML' }, media))).rejects.toThrow(/parse entities/);
  });
});

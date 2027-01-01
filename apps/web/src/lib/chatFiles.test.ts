import { describe, expect, it } from 'vitest';
import { CAPTION_MAX, CHAT_FILE_TYPES, chatFileProblem, mimeOf } from './chatFiles';

describe('files for a customer', () => {
  it('the page and the server take the same files', async () => {
    // Not a plain import: the website is built without that folder beside it.
    const file = '../../../../supabase/functions/_shared/chatFiles.ts';
    const server = await import(/* @vite-ignore */ new URL(file, import.meta.url).href);
    expect(CHAT_FILE_TYPES).toEqual(server.CHAT_FILE_TYPES);
    expect(CAPTION_MAX).toBe(server.CAPTION_MAX);
  });
  it('finds the type when the browser does not know it', () => {
    expect(mimeOf({ name: 'a.docx', type: '' })).toContain('wordprocessingml');
    expect(mimeOf({ name: 'a.m4a', type: 'audio/x-m4a' })).toBe('audio/mp4');
    expect(mimeOf({ name: 'a.exe', type: 'application/x-msdownload' })).toBe('application/x-msdownload');
    expect(mimeOf({ name: 'a.pdf', type: 'text/html' })).toBe('text/html');
  });
  it('says what is wrong', () => {
    expect(chatFileProblem('video/quicktime', 5)).toMatch(/MP4/);
    expect(chatFileProblem('video/mp4', 17 * 1024 * 1024)).toMatch(/up to 16 MB/);
    expect(chatFileProblem('application/pdf', 5)).toBeNull();
  });
});

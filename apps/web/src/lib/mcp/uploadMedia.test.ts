import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const { mimeFor, safeFilename, sniffMime } = await import('./uploadMedia');

describe('upload_media helpers', () => {
  it('keeps only a safe base name', () => {
    expect(safeFilename('C:\\Users\\me\\poster final.png')).toBe('poster_final.png');
    expect(safeFilename('../../etc/passwd')).toBe('passwd');
    expect(safeFilename('')).toBe('upload');
  });

  it('takes the mime type from the argument, else the extension', () => {
    expect(mimeFor('a.bin', 'image/png')).toBe('image/png');
    expect(mimeFor('clip.MOV')).toBe('video/quicktime');
    expect(mimeFor('notes.pdf')).toBeNull();
    expect(mimeFor('x.pdf', 'application/pdf')).toBeNull();
  });

  it('recognises files from their first bytes', () => {
    expect(sniffMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]))).toBe('image/png');
    expect(sniffMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    const mp4 = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
    expect(sniffMime(mp4)).toBe('video/mp4');
    expect(sniffMime(new TextEncoder().encode('%PDF-1.7'))).toBeNull();
  });
});

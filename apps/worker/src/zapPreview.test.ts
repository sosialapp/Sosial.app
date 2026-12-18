import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { previewWorthy } from './zapPreview';

describe('previewWorthy', () => {
  const now = Date.parse('2026-12-19T12:00:00Z');
  it('takes fresh messages with text', () => {
    expect(previewWorthy({ body: 'How much is it?', createdAt: '2026-12-19T11:00:00Z' }, now)).toBe(true);
  });
  it('skips empty text and messages older than 3 days', () => {
    expect(previewWorthy({ body: ' ', createdAt: '2026-12-19T11:00:00Z' }, now)).toBe(false);
    expect(previewWorthy({ body: 'Price?', createdAt: '2026-12-15T11:00:00Z' }, now)).toBe(false);
  });
});

describe('the preview never sends', () => {
  it('only claims, asks for an intent and saves it', () => {
    const src = readFileSync(join(__dirname, 'zapPreview.ts'), 'utf8');
    for (const bad of ['job_queue', 'reply_comment', 'inbox-send', '/rest/v1/']) expect(src).not.toContain(bad);
  });
});

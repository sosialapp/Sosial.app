import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Cloudflare swaps a 502 or 504 body for its own page, so the customer saw
// "HTTP 502" instead of the reason (Hashnode needs a Pro plan, 2026-12-29).
const FORMS = ['bluesky', 'discord', 'telegram', 'vk', 'wordpress', 'substack', 'devto', 'ghost', 'hashnode'];

describe('connect form errors reach the customer', () => {
  it.each(FORMS)('%s never answers 502 or 504', (form) => {
    const src = readFileSync(join(__dirname, '../app/api/oauth', form, 'route.ts'), 'utf8');
    expect(src).not.toMatch(/status:\s*50[24]/);
    expect(src).toMatch(/status:\s*400/);
  });
});

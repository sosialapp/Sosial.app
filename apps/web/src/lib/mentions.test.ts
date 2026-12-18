import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseTagInput, planMentions } from './mentions';

describe('web mentions copy', () => {
  it('matches the worker copy', () => {
    const worker = readFileSync(new URL('../../../worker/src/mentions.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const mine = readFileSync(new URL('./mentions.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(mine).toBe(worker);
  });

  it('plans what the composer previews', () => {
    const tags = parseTagInput('@alice bob@fosstodon.org').map((handle) => ({ handle }));
    expect(planMentions('instagram', tags).tags.map((t) => t.kind)).toEqual(['photo', 'skip']);
    expect(planMentions('mastodon', tags).tags.map((t) => t.kind)).toEqual(['link', 'link']);
    expect(planMentions('x', tags).tags.map((t) => t.kind)).toEqual(['link', 'plain']);
    expect(planMentions('facebook', tags).tags.map((t) => t.kind)).toEqual(['plain', 'plain']);
  });
});

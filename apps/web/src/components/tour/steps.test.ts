import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LOCALES } from '@/lib/i18n/locales';
import { tourMessages } from '@/lib/i18n/tour';
import { TOURS, midTask, tourFor } from './steps';

const SRC = join(__dirname, '..', '..');
const targets = [...new Set(Object.values(TOURS).flat().map((s) => s.target))];

/** Every .tsx outside the tour itself, as one text. */
const pages = (() => {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name);
      if (e.isDirectory()) {
        if (path !== __dirname) walk(path);
      } else if (e.name.endsWith('.tsx')) out.push(readFileSync(path, 'utf8'));
    }
  };
  walk(SRC);
  return out.join('\n');
})();

describe('page walkthroughs', () => {
  it('every spot is still marked on a page', () => {
    expect(targets.filter((name) => !new RegExp(`['"]${name}['"]`).test(pages))).toEqual([]);
  });

  it('every spot has a title and a text in every language, and nothing is left over', () => {
    const wanted = ['of', 'skip', 'back', 'next', 'done', ...targets.flatMap((name) => [`${name}.t`, `${name}.b`])].sort();
    for (const locale of LOCALES) {
      expect(Object.keys(tourMessages[locale]).sort(), locale).toEqual(wanted);
      expect(tourMessages[locale].of, locale).toMatch(/\{n\}.*\{total\}/);
      expect(Object.values(tourMessages[locale]).filter((text) => !text.trim() || text.includes('\u2014')), locale).toEqual([]);
    }
  });

  it('each page opens its own tour', () => {
    expect(tourFor('/post')).toBe('post');
    expect(tourFor('/queue')).toBe('posts');
    expect(tourFor('/calendar')).toBe('calendar');
    expect(tourFor('/calendar-month')).toBe('calendar');
    expect(tourFor('/community')).toBe('community');
    expect(tourFor('/community/automations')).toBe('replies');
    expect(tourFor('/link-page/edit')).toBe('linkEdit');
    expect(tourFor('/channels/posts')).toBeNull();
    expect(tourFor('/billing')).toBeNull();
  });

  it('waits while someone is connecting an account', () => {
    expect(midTask('?connected=tiktok')).toBe(true);
    expect(midTask('?w=1&setup=x,threads')).toBe(true);
    expect(midTask('')).toBe(false);
    expect(midTask('?tab=messages')).toBe(false);
  });
});

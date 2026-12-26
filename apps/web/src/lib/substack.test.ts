import { describe, expect, it } from 'vitest';
import { isOneTap, readyTarget, substackComposeUrl } from './substack';

describe('substackComposeUrl', () => {
  it('carries the text in the one field Substack reads', () => {
    const r = substackComposeUrl('Hi & bye?\n#1 café 🎉');
    expect(r.filled).toBe(true);
    expect(new URL(r.url).searchParams.get('text')).toBe('Hi & bye?\n#1 café 🎉');
    expect(r.url.startsWith('https://substack.com/compose?text=')).toBe(true);
  });

  it('opens an empty composer when the text is too long for a link', () => {
    expect(substackComposeUrl('ü'.repeat(2000))).toEqual({ url: 'https://substack.com/compose', filled: false });
    expect(substackComposeUrl('a'.repeat(3000)).filled).toBe(true);
  });

  it('never breaks on empty text or half an emoji', () => {
    expect(substackComposeUrl('  ').filled).toBe(false);
    expect(substackComposeUrl('cut \ud83c').filled).toBe(false);
  });
});

it('finds the channel that waits for the person', () => {
  expect(readyTarget([{ status: 'sent' }, { status: 'ready' }])).toEqual({ status: 'ready' });
  expect(readyTarget([{ status: 'queued' }])).toBeNull();
  expect(readyTarget(null)).toBeNull();
  expect(isOneTap('substack')).toBe(true);
  expect(isOneTap('x')).toBe(false);
});

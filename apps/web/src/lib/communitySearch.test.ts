import { describe, expect, it } from 'vitest';
import { aroundMatch, ilikeAny, matches, searchTerm, splitMatches } from './communitySearch';

describe('community search', () => {
  it('keeps words, drops filter and wildcard characters', () => {
    expect(searchTerm('  how much,  (price)? ')).toBe('how much price ?');
    expect(searchTerm('100% *off* "now"\\')).toBe('100 off now');
    expect(searchTerm('a_b')).toBe('a b');
    expect(searchTerm(' ,() ')).toBe('');
    expect(searchTerm('x'.repeat(200))).toHaveLength(80);
  });

  it('builds an or= filter over the columns', () => {
    expect(ilikeAny(['body', 'author_name'], 'price')).toBe('body.ilike.*price*,author_name.ilike.*price*');
  });

  it('matches and splits ignoring case', () => {
    expect(matches('What is the PRICE?', 'price')).toBe(true);
    expect(matches('hello', '')).toBe(false);
    expect(matches(null, 'a')).toBe(false);
    expect(splitMatches('Price and price', 'price')).toEqual([
      { text: 'Price', hit: true },
      { text: ' and ', hit: false },
      { text: 'price', hit: true },
    ]);
    expect(splitMatches('nothing here', 'zzz')).toEqual([{ text: 'nothing here', hit: false }]);
  });

  it('cuts a long line so the match shows', () => {
    const line = 'Thanks so much for the lovely video yesterday, what is the price of the blue one?';
    expect(aroundMatch(line, 'price').startsWith('…')).toBe(true);
    expect(aroundMatch(line, 'price')).toContain('price of the blue one?');
    expect(aroundMatch('Price?', 'price')).toBe('Price?');
    expect(aroundMatch(line, 'zzz')).toBe(line);
  });
});

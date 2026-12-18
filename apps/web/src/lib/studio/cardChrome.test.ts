import { describe, expect, it } from 'vitest';
import { cardCount, type CardCounts } from './model';

describe('card chrome counts', () => {
  it('trims custom counts and treats blank values as unset', () => {
    const counts: CardCounts = {
      likes: ' 1.2K ',
      comments: '',
      reposts: '   ',
      shares: '48',
    };
    expect(cardCount(counts, 'likes')).toBe('1.2K');
    expect(cardCount(counts, 'comments')).toBeUndefined();
    expect(cardCount(counts, 'reposts')).toBeUndefined();
    expect(cardCount(counts, 'shares')).toBe('48');
    expect(cardCount(counts, 'views')).toBeUndefined();
    expect(cardCount(undefined, 'likes')).toBeUndefined();
  });
});

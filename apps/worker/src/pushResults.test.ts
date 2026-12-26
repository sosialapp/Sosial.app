import { describe, expect, it } from 'vitest';
import { composeResultPush } from './pushResults.js';

describe('composeResultPush', () => {
  it('uses the grouped sent notification as it is', () => {
    const p = composeResultPush('target_sent', [
      { title: 'Published to Instagram @sosial, TikTok @sosial', body: 'Launch day is live.' },
    ]);
    expect(p).toEqual({ title: 'Published to Instagram @sosial, TikTok @sosial', body: 'Launch day is live.' });
  });

  it('keeps one failure as its own message with the network reason', () => {
    const p = composeResultPush('target_failed', [
      { title: 'Could not publish to TikTok @sosial', body: 'TikTok session expired, reconnect TikTok.' },
    ]);
    expect(p?.title).toBe('Could not publish to TikTok @sosial');
    expect(p?.body).toBe('TikTok session expired, reconnect TikTok.');
  });

  it('folds several failures into one push that names every channel', () => {
    const p = composeResultPush('target_failed', [
      { title: 'Could not publish to Instagram @a', body: 'x' },
      { title: 'Could not publish to X @a', body: 'y' },
      { title: 'Could not publish to Threads @a', body: 'z' },
    ]);
    expect(p?.title).toBe('Could not publish to 3 channels');
    expect(p?.body).toBe('Instagram @a, X @a, Threads @a. Open Sosial to see why and retry.');
  });

  it('keeps a channel-expired notice as written', () => {
    const p = composeResultPush('channel_expired', [{ title: 'Reconnect TikTok', body: 'The login expired.' }]);
    expect(p).toEqual({ title: 'Reconnect TikTok', body: 'The login expired.' });
  });

  it('says when a one-tap post is ready', () => {
    const p = composeResultPush('target_ready', [{ title: 'Time to post on Substack', body: 'Launch day' }]);
    expect(p).toEqual({ title: 'Time to post on Substack', body: 'Launch day' });
  });

  it('clips long text and says nothing when there is nothing', () => {
    const p = composeResultPush('target_sent', [{ title: 'T'.repeat(300), body: 'B'.repeat(400) }]);
    expect(p!.title.length).toBeLessThanOrEqual(100);
    expect(p!.body.length).toBeLessThanOrEqual(180);
    expect(composeResultPush('target_failed', [])).toBeNull();
    expect(composeResultPush('target_sent', [{ title: '', body: '' }])).toBeNull();
  });
});

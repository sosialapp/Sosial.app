import { describe, expect, it } from 'vitest';
import { commentsBlocked } from './channelReconnect';

describe('commentsBlocked', () => {
  it('reads only a true flag', () => {
    expect(commentsBlocked({ commentsBlocked: true })).toBe(true);
    expect(commentsBlocked({ commentsBlocked: false })).toBe(false);
    expect(commentsBlocked({ commentsBlocked: 'true' })).toBe(false);
    expect(commentsBlocked({})).toBe(false);
    expect(commentsBlocked(null)).toBe(false);
  });
});

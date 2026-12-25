import { describe, expect, it } from 'vitest';
import { isMetaAppLimit, publishErrorKind } from './publishErrors';

describe('publishErrorKind', () => {
  it('treats the three reported failures as retryable', () => {
    expect(publishErrorKind('Application request limit reached')).toBe('rate');
    expect(publishErrorKind('fetch failed')).toBe('transient');
    expect(publishErrorKind('Video: LinkedIn video finalize failed. (502)')).toBe('transient');
  });

  it('spots Meta throttle codes and 429s', () => {
    expect(publishErrorKind('(#4) Application request limit reached')).toBe('rate');
    expect(publishErrorKind('(#32) Page request limit reached')).toBe('rate');
    expect(publishErrorKind('HTTP 429 Too Many Requests')).toBe('rate');
  });

  it('retries network errors and 5xx', () => {
    expect(publishErrorKind('TypeError: fetch failed')).toBe('transient');
    expect(publishErrorKind('read ECONNRESET')).toBe('transient');
    expect(publishErrorKind('X media upload failed (503)')).toBe('transient');
    expect(publishErrorKind('The operation was aborted due to timeout')).toBe('transient');
  });

  it('retries uploads the network is still preparing', () => {
    expect(publishErrorKind('Instagram media is still processing (IN_PROGRESS).')).toBe('transient');
    expect(publishErrorKind('Threads container not ready after 90s (IN_PROGRESS), retry shortly.')).toBe('transient');
    expect(publishErrorKind('X is not accepting logins right now, try again later.')).toBe('transient');
  });

  it('never retries a post TikTok may already have', () => {
    expect(publishErrorKind('TikTok is still processing, check the TikTok app in a few minutes (the post may still land).')).toBe('permanent');
  });

  it('fails real problems at once', () => {
    expect(publishErrorKind('Video: over 200 MB, trim or compress it.')).toBe('permanent');
    expect(publishErrorKind('Error validating access token: Session has expired')).toBe('permanent');
    expect(publishErrorKind('Permission denied (403)')).toBe('permanent');
    expect(publishErrorKind('LinkedIn could not process the video (use MP4, H.264, 3 s to 10 min).')).toBe('permanent');
    expect(publishErrorKind('Caption too long')).toBe('permanent');
    expect(publishErrorKind(undefined)).toBe('permanent');
  });

  it('knows the app-wide Meta limit', () => {
    expect(isMetaAppLimit('Application request limit reached')).toBe(true);
    expect(isMetaAppLimit('(#32) Page request limit reached')).toBe(false);
  });
});

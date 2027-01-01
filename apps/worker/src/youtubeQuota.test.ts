import { describe, expect, it } from 'vitest';
import { BACKGROUND_SHARE, YoutubeBudget, dailyQuota, isDailyQuotaError, isYoutubeCall, quotaResetAt } from './youtubeQuota';
import { noteResponse, runTracked } from './usage';
import { uploadsPlaylist } from './adapters/youtube';

const RESET = Date.parse('2026-12-30T08:00:00Z'); // midnight Pacific
const HOUR = 60 * 60_000;
const none = { get: () => null };
const URL_YT = 'https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true';
const empty = { error: { code: 403, message: 'exceeded', errors: [{ domain: 'youtube.quota', reason: 'quotaExceeded' }] } };

describe('youtube allowance', () => {
  it('starts a new day at midnight Pacific', () => {
    expect(quotaResetAt(RESET - HOUR)).toBe(RESET);
    expect(quotaResetAt(RESET)).toBe(RESET + 24 * HOUR);
  });

  it('stops sweeps at their share, still allows a refresh, and opens again the next day', () => {
    const b = new YoutubeBudget();
    expect(b.heldUntil(false, RESET)).toBeNull();
    b.spend(dailyQuota() * BACKGROUND_SHARE, false, RESET + HOUR);
    expect(b.heldUntil(false, RESET + HOUR)).toBe(RESET + 24 * HOUR);
    expect(b.heldUntil(true, RESET + HOUR)).toBeNull();
    expect(b.heldUntil(false, RESET + 24 * HOUR)).toBeNull();
  });

  it('holds everything once Google says the day is used up', () => {
    const b = new YoutubeBudget();
    b.spend(1, true, RESET + HOUR);
    expect(b.heldUntil(true, RESET + HOUR)).toBe(RESET + 24 * HOUR);
  });

  it('assumes an even day after a restart', () => {
    const b = new YoutubeBudget();
    b.spend(b.cap / 2 - 1, false, RESET + 12 * HOUR);
    expect(b.heldUntil(false, RESET + 12 * HOUR)).toBeNull();
    b.spend(1, false, RESET + 12 * HOUR);
    expect(b.heldUntil(false, RESET + 12 * HOUR)).not.toBeNull();
  });

  it('tells the daily limit from the per-minute one', () => {
    expect(isDailyQuotaError(empty)).toBe(true);
    expect(isDailyQuotaError({ error: { errors: [{ reason: 'rateLimitExceeded' }] } })).toBe(false);
    expect(isDailyQuotaError({ items: [] })).toBe(false);
  });

  it('counts only YouTube Data API reads', () => {
    expect(isYoutubeCall(URL_YT)).toBe(true);
    expect(isYoutubeCall('https://mybusiness.googleapis.com/v4/x')).toBe(false);
    expect(isYoutubeCall(undefined)).toBe(false);
  });

  it('a tracked job counts its reads and parks the channel until the reset', async () => {
    const { tracker } = await runTracked(async () => {
      noteResponse(200, none, { items: [] }, URL_YT);
      noteResponse(403, none, empty, URL_YT);
    });
    expect(tracker).toMatchObject({ youtubeUnits: 2, youtubeEmpty: true, limited: true });
    expect(tracker.until).toBeGreaterThan(Date.now());
  });

  it('knows the uploads list from the channel id', () => {
    expect(uploadsPlaylist('UC4TShDt7CY41ER8lzA2VIMQ')).toBe('UU4TShDt7CY41ER8lzA2VIMQ');
    expect(uploadsPlaylist('UC_me')).toBe('');
    expect(uploadsPlaylist(null)).toBe('');
  });
});

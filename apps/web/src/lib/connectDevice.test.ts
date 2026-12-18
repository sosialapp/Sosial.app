import { describe, expect, it } from 'vitest';
import { deviceOf } from './connectEvents';

describe('deviceOf', () => {
  it('tells phones, desktops and in-app browsers apart', () => {
    expect(deviceOf('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1')).toBe('iPhone');
    expect(deviceOf('Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36')).toBe('Android');
    expect(deviceOf('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36')).toBe('desktop');
    expect(deviceOf('Mozilla/5.0 (Linux; Android 14; wv) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36 musical_ly_2023')).toBe('Android, TikTok app');
    expect(deviceOf('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Mobile/15E148 Instagram 360.0')).toBe('iPhone, Instagram app');
    expect(deviceOf('Mozilla/5.0 (Linux; Android 13; Pixel 7; wv) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36')).toBe('Android, in-app browser');
    expect(deviceOf(null)).toBe('unknown');
  });
});

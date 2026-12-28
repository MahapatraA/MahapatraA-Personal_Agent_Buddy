import { describe, expect, it } from 'vitest';
import { validScheduleTimezone, wallTimeLabel, nextRunLabel } from '../src/schedule-display';
import { englishLocale } from '../src/voice-locale';
describe('device scheduling and speech defaults', () => {
  it('converts wall time correctly and validates zones', () => {
    expect(wallTimeLabel('00:00')).toBe('12:00 AM');
    expect(wallTimeLabel('21:57')).toBe('9:57 PM');
    expect(wallTimeLabel('25:00')).toBe('Enter a valid time');
    expect(validScheduleTimezone('Asia/Kolkata')).toBe(true);
    expect(validScheduleTimezone('invalid')).toBe(false);
    expect(nextRunLabel('invalid', 'Asia/Kolkata')).toBe('Unavailable');
  });
  it('prefers an installed English recognition locale', () => {
    expect(englishLocale(['hi-IN', 'en_IN'], 'en-US')).toBe('en-IN');
    expect(englishLocale(['en-IN', 'en-US'], 'en-US')).toBe('en-US');
    expect(englishLocale([], 'en-IN')).toBe('en-IN');
    expect(englishLocale(['en-US', 'en-IN'], 'hi-IN')).toBe('en-IN');
    expect(englishLocale(['en-US', 'en-IN'], 'en_IN')).toBe('en-IN');
  });
});

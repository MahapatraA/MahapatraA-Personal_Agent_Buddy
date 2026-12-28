import { describe, expect, it } from 'vitest';
import { alarmTimes } from '../src/event-alarm-policy';
describe('Calendar event alarm policy', () => {
  const now = Date.parse('2031-01-01T04:00:00Z');
  it('computes exact absolute time from Calendar preview and custom offset', () => {
    expect(alarmTimes('2031-01-02T04:30:00Z', 15, now)).toEqual({
      event: Date.parse('2031-01-02T04:30:00Z'), at: Date.parse('2031-01-02T04:15:00Z')
    });
    expect(alarmTimes('2031-01-02T04:30:00Z', 0, now).at).toBe(Date.parse('2031-01-02T04:30:00Z'));
  });
  it('rejects elapsed, invalid, excessive and fractional alarms', () => {
    for (const minutes of [-1, 0.5, 10081, 31]) {
      expect(() => alarmTimes('2031-01-01T04:30:00Z', minutes, now)).toThrow();
    }
    expect(() => alarmTimes('invalid', 15, now)).toThrow();
    expect(() => alarmTimes('2033-01-01T04:30:00Z', 15, now)).toThrow();
  });
});

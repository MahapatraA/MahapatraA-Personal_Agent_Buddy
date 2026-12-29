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

import { standaloneAlarmTime, standaloneRegistration } from '../src/event-alarm-policy';
describe('R2 standalone device alarms', () => {
  it('rejects invalid dates, past times and dates beyond the 30-day window', () => {
    const now = new Date(2031, 0, 1, 8).getTime();
    expect(standaloneAlarmTime('2031-01-02','10:30',now)).toBe(new Date(2031,0,2,10,30).toISOString());
    for (const [date,time] of [['2031-02-30','10:00'],['2031-01-01','07:00'],['2031-01-02','25:00'],['2031-03-01','10:00']])
      expect(() => standaloneAlarmTime(date,time,now)).toThrow();
  });
  it('reports success only for the exact newly registered native occurrence', () => {
    const item={eventId:'buddy-reminder:approval', at:100, label:'Interview', scheduled:true, ringing:false};
    expect(standaloneRegistration([item],'approval','Interview',100)).toBe(true);
    for (const bad of [{...item,scheduled:false},{...item,at:101},{...item,ringing:true},{...item,label:'other'},{...item,eventId:'other'}])
      expect(standaloneRegistration([bad],'approval','Interview',100)).toBe(false);
  });
});

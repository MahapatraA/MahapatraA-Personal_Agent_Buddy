import { describe, it, expect } from 'vitest';
import { matchAlarmBriefing, validAlarmInvitation } from '../src/briefing-alarm-policy';
import type { Briefing, BriefingSettings } from '../src/api';
const at = Date.parse('2026-12-27T16:27:00Z');
const invitation = { id: '11111111-2222-3333-4444-555555555555', at, date: '2026-12-27', slot: '21:57' };
const settings: BriefingSettings = { enabled: true, time: '08:00', times: ['08:00','21:57'], timezone: 'Asia/Kolkata', push: false, includeGmail: true, includeCalendar: false };
const item: Briefing = { localDate: invitation.date, slot: invitation.slot, generatedAt: new Date(at+5000).toISOString(), sourceStatus: 'available', emails: [], truncated: false, gmailDigest: null, calendarStatus: 'not_requested', events: [], calendarTruncated: false };
describe('native alarm briefing selection', () => {
  it('matches the exact local date and slot, even if newer unrelated history exists', () => {
    expect(matchAlarmBriefing(invitation, settings, [{...item, slot: '08:00'}, item], at+10000)).toBe(item);
  });
  it('never reads previous dates, other slots, stale generation or future data', () => {
    for (const candidate of [{ ...item, localDate: '2026-12-26' }, {...item, slot:'08:00'}, {...item, generatedAt: new Date(at-60001).toISOString()}, {...item, generatedAt: new Date(at+10001).toISOString()}])
      expect(matchAlarmBriefing(invitation, settings, [candidate], at+10000)).toBeUndefined();
  });
  it('rejects disabled schedules, removed slots, expired and future invitations', () => {
    expect(matchAlarmBriefing(invitation, {...settings, enabled:false}, [item], at+10000)).toBeUndefined();
    expect(matchAlarmBriefing(invitation, {...settings, times:['08:00']}, [item], at+10000)).toBeUndefined();
    expect(matchAlarmBriefing(invitation, settings, [item], at+300000)).toBeUndefined();
    expect(matchAlarmBriefing(invitation, settings, [item], at-1)).toBeUndefined();
  });
  it('validates native handoff shape', () => {
    expect(validAlarmInvitation(invitation)).toBe(true);
    expect(validAlarmInvitation({...invitation, at: NaN})).toBe(false);
    expect(validAlarmInvitation({...invitation, slot:'99:00'})).toBe(false);
    expect(validAlarmInvitation(null)).toBe(false);
  });
});

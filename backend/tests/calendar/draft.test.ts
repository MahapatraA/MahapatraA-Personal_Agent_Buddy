import { describe, expect, it } from 'vitest';
import { draftDayStillCurrent, stepEventDraft, type EventDraft } from '../../src/integrations/calendar/draft';
import { parseEventRequest } from '../../src/integrations/calendar/event';
const now = Date.parse('2026-12-28T10:00:00Z');
const zone = 'Asia/Kolkata';
const connectionId = '10000000-0000-4000-8000-000000000001';
function collect(message: string, previous?: EventDraft) {
  const step = stepEventDraft(message, previous, now);
  expect(step?.kind).toBe('collect');
  if (step?.kind !== 'collect') throw Error('Expected collection');
  return step.draft;
}
describe('user-authored calendar slot collection', () => {
  it('collects a name, exact date, start time, optional duration and reminder', () => {
    let draft = collect('Create a calendar event');
    draft = collect('Interview', draft);
    draft = collect('3 January 2027', draft);
    draft = collect('At six thirty pm for one hour', draft);
    const step = stepEventDraft('Thirty minutes before', draft, now);
    expect(step?.kind).toBe('ready');
    if (step?.kind !== 'ready') throw Error('Expected completed draft');
    expect(parseEventRequest(step.request, new Date(now), zone, connectionId)).toMatchObject({
      title: 'Interview', start: '2027-01-03T13:00:00.000Z', end: '2027-01-03T14:00:00.000Z', reminderMinutes: 30
    });
  });
  it('retains valid slots when an initial time is ambiguous, and never silently keeps an invalid correction', () => {
    const initial = collect('Schedule interview tomorrow at 10 remind me 15 minutes before');
    expect(initial).toMatchObject({ title: 'interview', day: 'tomorrow', reminder: 15 });
    expect(initial.time).toBeUndefined();
    expect(stepEventDraft('10 am', initial, now)?.kind).toBe('ready');
    expect(stepEventDraft('am', initial, now)?.kind).toBe('ready');
    const draft = collect('Schedule interview tomorrow at 10 am');
    const corrected = collect('Actually 14 pm', draft);
    expect(corrected.time).toBeUndefined();
    expect(collect('15 minutes before', corrected).time).toBeUndefined();
  });
  it('requires an explicit date and rejects unsupported instructions instead of treating them as titles', () => {
    expect(collect('Schedule interview at 10 am remind me 15 minutes before').day).toBeUndefined();
    for (const question of ['Schedule it', 'Schedule send email tomorrow', 'Schedule an interview and delete emails'])
      expect(stepEventDraft(question, undefined, now)?.kind).toBe('cancel');
    const noTitle = collect('Schedule a calendar event');
    expect(stepEventDraft('Have any emails landed?', noTitle, now)).toBeNull();
    expect(stepEventDraft('Show my calendar', noTitle, now)).toBeNull();
    expect(stepEventDraft('Schedule a reminder in 20 minutes', noTitle, now)).toBeNull();
    expect(stepEventDraft('Cancel event', noTitle, now)?.kind).toBe('cancel');
    expect(stepEventDraft('Yes', noTitle, now)?.kind).toBe('collect');
  });
});

describe('F5 natural spoken slots', () => {
  it('collects relative dates, explicit morning/evening and fractional reminders', () => {
    const name = collect('Schedule interview');
    const day = collect('Next Friday', name);
    expect(day.day).toBe('next friday');
    const time = collect('Ten in the morning for half an hour', day);
    expect(time).toMatchObject({ time: '10 am', duration: 30 });
    const ready = stepEventDraft('Remind me a quarter of an hour before', time, now);
    expect(ready?.kind).toBe('ready');
    if (ready?.kind !== 'ready') throw Error('Expected event');
    expect(parseEventRequest(ready.request, new Date(now), zone, connectionId)).toMatchObject({
      start: '2027-01-08T04:30:00.000Z', end: '2027-01-08T05:00:00.000Z', reminderMinutes: 15
    });
  });
  it('asks for AM/PM and an explicit reminder without assuming either', () => {
    const draft = collect('I have an interview day after tomorrow at ten remind me');
    expect(draft).toMatchObject({ title: 'interview', day: 'day after tomorrow', ambiguousHour: '10' });
    const timed = collect('pm', draft);
    expect(timed.time).toBe('10 pm');
    expect(stepEventDraft('Remind me when the event starts', timed, now)?.kind).toBe('ready');
  });
  it('does not carry a relative date across midnight', () => {
    const draft = collect('Schedule interview in two days at noon');
    const later = new Date(now + 86400000);
    const ready = stepEventDraft('Half an hour before', draft, +later);
    if (ready?.kind !== 'ready') throw Error('Expected event');
    expect(draftDayStillCurrent(ready.request, ready.dayEnteredAt, later, zone)).toBe(false);
  });
});

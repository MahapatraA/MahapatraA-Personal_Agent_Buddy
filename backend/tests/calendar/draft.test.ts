import { describe, expect, it } from 'vitest';
import { stepEventDraft, type EventDraft } from '../../src/integrations/calendar/draft';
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
    for (const question of ['Schedule it', 'Schedule an interview next Monday', 'Schedule send email tomorrow', 'Schedule an interview and delete emails'])
      expect(stepEventDraft(question, undefined, now)?.kind).toBe('cancel');
    const noTitle = collect('Schedule a calendar event');
    expect(stepEventDraft('Have any emails landed?', noTitle, now)).toBeNull();
    expect(stepEventDraft('Show my calendar', noTitle, now)).toBeNull();
    expect(stepEventDraft('Schedule a reminder in 20 minutes', noTitle, now)).toBeNull();
    expect(stepEventDraft('Cancel event', noTitle, now)?.kind).toBe('cancel');
    expect(stepEventDraft('Yes', noTitle, now)?.kind).toBe('collect');
  });
});

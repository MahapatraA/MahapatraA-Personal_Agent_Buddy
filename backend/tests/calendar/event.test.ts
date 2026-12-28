import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { buildManualEvent, manualEventInput, parseEventRequest, resolveWallTime, validateEvent } from '../../src/integrations/calendar/event';
import { CalendarClient } from '../../src/integrations/calendar/client';
import { CALENDAR_SCOPE, CALENDAR_WRITE_SCOPE } from '../../src/integrations/calendar/config';
import { actionFingerprint, parseAction } from '../../src/approvals/actions';
import { planRequest } from '../../src/agents/planner';
import { classifyCommand, CommandRouter } from '../../src/agents/commands';
const now = new Date('2031-01-01T04:00:00Z'), connectionId = randomUUID(), zone = 'Asia/Kolkata';
const text = 'Schedule my OA tomorrow at 6 pm remind me 15 minutes before';
const event = parseEventRequest(text, now, zone, connectionId)!;
const cfg = { clientId: 'client', clientSecret: 'secret', redirectUri: 'https://example.org/api/integrations/calendar/callback', key: Buffer.alloc(32, 12) };
const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
describe('M27.4 calendar event proposals', () => {
  it('resolves voice/typed requests without a model with exact UTC times and custom reminder', () => {
    expect(event).toEqual({ title: 'OA', start: '2031-01-02T12:30:00.000Z', end: '2031-01-02T13:00:00.000Z', timezone: zone, reminderMinutes: 15, connectionId });
    expect(classifyCommand('Hey Buddy, ' + text)).toEqual({ kind: 'calendar', eventRequest: text });
    expect(parseEventRequest('I want to do the OA at 6 pm remind me before 15 min', now, zone, connectionId)).toBeNull();
    expect(parseEventRequest('I want to do the OA today at 6 pm remind me before 15 min', now, zone, connectionId)?.start).toBe('2031-01-01T12:30:00.000Z');
    expect(parseEventRequest('Create an event called Interview 2031-01-03 at 18:00 for 60 minutes remind me 30 minutes before', now, zone, connectionId)).toMatchObject({ start: '2031-01-03T12:30:00.000Z', end: '2031-01-03T13:30:00.000Z' });
    expect(classifyCommand('Schedule a reminder at 6 pm')).toEqual({ kind: 'reminder', request: 'Schedule a reminder at 6 pm' });
  });
  it('rejects unclear, invalid, past, mixed and excessive requests, including DST gaps and overlaps', () => {
    for (const phrase of ['Schedule OA at 6 remind me 15 minutes before', 'Schedule OA at 25:00 remind me 15 minutes before',
      'Schedule OA 2031-02-30 at 6 pm remind me 15 minutes before', 'Schedule OA at 6 am remind me 15 minutes before',
      'Schedule OA tomorrow at 6 pm remind me 99999 minutes before', 'Schedule OA and then send email tomorrow at 6 pm remind me 15 minutes before',
      'Schedule OA tomorrow at 6 pm for 999 minutes remind me 15 minutes before', 'Schedule OA at 6 pm']) {
      expect(parseEventRequest(phrase, now, zone, connectionId), phrase).toBeNull();
    }
    expect(resolveWallTime('2031-03-09', 2, 30, 'America/New_York')).toBeNull();
    expect(resolveWallTime('2031-11-02', 1, 30, 'America/New_York')).toBeNull();
    expect(() => validateEvent(event, new Date(event.start))).toThrow();
  });
  it('requires explicit actions and authorized connection before creating a pending proposal', async () => {
    const status = vi.fn().mockResolvedValue({ configured: true, connected: true, writeAccess: true });
    const propose = vi.fn().mockResolvedValue(randomUUID());
    const router = new CommandRouter({ calendar: { status, list: vi.fn() }, now: () => now, connection: vi.fn().mockResolvedValue(connectionId),
      briefings: { settings: vi.fn().mockResolvedValue({ timezone: zone }), list: vi.fn() }, approvals: { propose } });
    const command = classifyCommand(text)!, user = randomUUID(), run = randomUUID();
    expect(await router.execute(command, user, undefined, { id: run, allowActions: false })).toContain('Enable action proposals');
    expect(propose).not.toHaveBeenCalled();
    status.mockResolvedValueOnce({ configured: true, connected: true, writeAccess: false });
    expect(await router.execute(command, user, undefined, { id: run, allowActions: true })).toContain('separate authorization');
    expect(propose).not.toHaveBeenCalled();
    expect(await router.execute(command, user, undefined, { id: run, allowActions: true })).toContain('No event has been created');
    expect(propose).toHaveBeenCalledExactlyOnceWith(user, run, 'calendar-event', 'calendar_create', event);
  });
  it('binds exact preview to connection, event time and reminder', () => {
    const id = randomUUID(), user = randomUUID(), run = randomUUID(), action = parseAction('calendar_create', event);
    if (action.kind !== 'calendar_create') throw Error();
    const fingerprint = actionFingerprint(id, user, run, action);
    for (const change of [{ connectionId: randomUUID() }, { reminderMinutes: 5 }, { start: event.end }, { title: 'different' }])
      expect(actionFingerprint(id, user, run, { ...action, ...change })).not.toBe(fingerprint);
    expect(() => parseAction('calendar_create', { ...event, attendees: ['test@example.org'] })).toThrow();
  });
  it('requests exact write scope only when explicitly selected, rejects scope mismatch, inserts only approved primary-calendar fields', async () => {
    const id = randomUUID(), providerId = id.replace(/-/g, '');
    const token = { access_token: 'a', refresh_token: 'r', token_type: 'Bearer' };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply({ ...token, scope: CALENDAR_WRITE_SCOPE }))
      .mockResolvedValueOnce(reply({ ...token, scope: CALENDAR_SCOPE })).mockResolvedValueOnce(reply({ id: providerId, status: 'confirmed' }));
    const read = new CalendarClient(cfg, fetcher), write = new CalendarClient(cfg, fetcher, true);
    expect(new URL(read.authorizationUrl('state', 'verifier')).searchParams.get('scope')).toBe(CALENDAR_SCOPE);
    expect(new URL(write.authorizationUrl('state', 'verifier')).searchParams.get('scope')).toBe(CALENDAR_WRITE_SCOPE);
    await expect(read.create('a', id, event, now)).rejects.toMatchObject({ status: 403 });
    expect(fetcher).not.toHaveBeenCalled();
    expect(await write.exchange('code', 'verifier')).toEqual({ access: 'a', refresh: 'r' });
    await expect(write.exchange('code', 'verifier')).rejects.toMatchObject({ status: 409 });
    expect(await write.create('a', id, event, now)).toBe(id);
    const [url, init] = fetcher.mock.calls[2];
    expect(url).toBe('https://www.googleapis.com/calendar/v3/calendars/primary/events?sendUpdates=none&fields=id,status');
    expect(JSON.parse(String(init?.body))).toEqual({ id: providerId, summary: event.title, start: { dateTime: event.start, timeZone: zone },
      end: { dateTime: event.end, timeZone: zone }, reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 15 }] } });
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' });
    fetcher.mockResolvedValueOnce(reply({ id: 'wrong', status: 'confirmed' }));
    await expect(write.create('a', id, event, now)).rejects.toMatchObject({ status: 502 });
  });
});

describe('M31.5 manual and spoken Calendar requests', () => {
  it('resolves the form in the selected time zone and rejects invalid or elapsed reminders', () => {
    const input = manualEventInput.parse({ title: 'Interview', date: '2031-01-02', time: '10:00', timezone: zone, durationMinutes: 45, reminderMinutes: 15 });
    expect(buildManualEvent(input, connectionId, now)).toMatchObject({ title: 'Interview', start: '2031-01-02T04:30:00.000Z', end: '2031-01-02T05:15:00.000Z', reminderMinutes: 15, connectionId });
    expect(() => buildManualEvent({ ...input, date: '2031-01-01', time: '09:35' }, connectionId, now)).toThrow();
    expect(() => buildManualEvent({ ...input, date: '2031-03-09', time: '02:30', timezone: 'America/New_York' }, connectionId, now)).toThrow();
    expect(manualEventInput.safeParse({ ...input, durationMinutes: 0 }).success).toBe(false);
  });
  it('routes natural declarative requests and spoken explicit dates through the approval planner', () => {
    for (const phrase of ['Hey Buddy, my interview is tomorrow at 10 am, remind me 15 minutes before',
      'I have an interview tomorrow at 10 a.m., remind me before 15 mins',
      'Schedule interview on January 2nd, 2031 at 10 am and remind me 15 minutes before',
      'I have an interview on 2 January 2031 at 10 am, remind me 15 minutes before']) {
      const plan = planRequest(phrase);
      expect(plan.kind, phrase).toBe('single');
      if (plan.kind !== 'single' || plan.command.kind !== 'calendar') throw Error(phrase);
      expect(parseEventRequest(plan.command.eventRequest!, now, zone, connectionId), phrase).toMatchObject({ start: '2031-01-02T04:30:00.000Z', reminderMinutes: 15 });
    }
    expect(parseEventRequest('Schedule interview tomorrow at 10 am remind me 2 hours before', now, zone, connectionId)?.reminderMinutes).toBe(120);
    expect(planRequest('My interview is tomorrow at 10 am').kind).toBe('chat');
    expect(planRequest('My interview is tomorrow at 10 am, remind me 15 minutes before and send an email').kind).toBe('clarify');
  });
  it('uses the requesting device zone for a voice proposal, not an old UTC briefing setting', async () => {
    const propose = vi.fn().mockResolvedValue(randomUUID());
    const router = new CommandRouter({ calendar: { status: vi.fn().mockResolvedValue({ configured: true, connected: true, writeAccess: true }), list: vi.fn() },
      now: () => now, connection: vi.fn().mockResolvedValue(connectionId), briefings: { settings: vi.fn().mockResolvedValue({ timezone: 'UTC' }), list: vi.fn() }, approvals: { propose } });
    const command = classifyCommand('My interview is tomorrow at 10 am, remind me 15 minutes before')!;
    await router.execute(command, randomUUID(), undefined, { id: randomUUID(), allowActions: true, deviceTimezone: zone });
    expect(propose.mock.calls[0][4]).toMatchObject({ timezone: zone, start: '2031-01-02T04:30:00.000Z' });
  });
});

it('never absorbs an unsupported date into the event title and proposes today', () => {
  for (const date of ['next week', 'on January 3', '03/01/2031', 'yesterday']) {
    expect(parseEventRequest('Schedule interview ' + date + ' at 6 pm remind me 15 minutes before', now, zone, connectionId), date).toBeNull();
  }
});

describe('F5 natural Calendar scheduling', () => {
  it.each([
    ['Schedule interview day after tomorrow at noon remind me half an hour before', '2031-01-03T06:30:00.000Z', 30, 30],
    ['I have an interview on Friday at ten in the morning and remind me a quarter of an hour before', '2031-01-03T04:30:00.000Z', 15, 30],
    ['My interview is next Monday at quarter past six pm, remind me before an hour', '2031-01-06T12:45:00.000Z', 60, 30],
    ['Schedule interview in two weeks at half past six pm for one and a half hours remind me 20 minutes before', '2031-01-15T13:00:00.000Z', 20, 90],
    ['Schedule interview at ten am on 3 January 2031 and remind me at the start time', '2031-01-03T04:30:00.000Z', 0, 30],
    ['Schedule interview this Sunday at midnight remind me 15 minutes before', '2031-01-04T18:30:00.000Z', 15, 30],
    ['Schedule interview in a week at quarter to six pm for 2 hours remind me 15 minutes before', '2031-01-08T12:15:00.000Z', 15, 120],
  ])('routes and resolves %s', (phrase, start, reminderMinutes, duration) => {
    const plan = planRequest(phrase);
    expect(plan.kind).toBe('single');
    if (plan.kind !== 'single' || plan.command.kind !== 'calendar') throw Error('Not Calendar');
    const event = parseEventRequest(plan.command.eventRequest!, now, zone, connectionId);
    expect(event).toMatchObject({ title: 'interview', start, reminderMinutes, timezone: zone, connectionId });
    expect((Date.parse(event!.end) - Date.parse(event!.start)) / 60000).toBe(duration);
  });
  it('defines weekday semantics in the device zone and does not guess unsupported or ambiguous details', () => {
    const at = new Date('2031-01-02T23:30:00Z'); // Friday in India, Thursday UTC
    expect(parseEventRequest('Schedule interview Friday at 10 am remind me 15 minutes before', at, zone, connectionId)?.start).toBe('2031-01-10T04:30:00.000Z');
    expect(parseEventRequest('Schedule interview this Friday at 10 am remind me 15 minutes before', at, zone, connectionId)?.start).toBe('2031-01-03T04:30:00.000Z');
    for (const phrase of [
      'Schedule interview this Monday at noon remind me 15 minutes before',
      'Schedule interview in zero days at noon remind me 15 minutes before',
      'Schedule interview in 367 days at noon remind me 15 minutes before',
      'Schedule interview next next Friday at noon remind me 15 minutes before',
      'Schedule interview after tomorrow at noon remind me 15 minutes before',
      'Schedule interview tomorrow at ten remind me 15 minutes before',
      'Schedule interview tomorrow at morning remind me 15 minutes before',
      'Schedule interview tomorrow at quarter to twelve am remind me 15 minutes before',
      'Schedule interview tomorrow at 10 am remind me approximately 15 minutes before',
      'Schedule interview 3 February at 10 am remind me 15 minutes before',
      'Schedule interview tomorrow at 10 am remind me half an hour before and send email'
    ]) expect(parseEventRequest(phrase, now, zone, connectionId), phrase).toBeNull();
    expect(planRequest('Schedule interview next Friday at noon and remind me half an hour before and send email').kind).toBe('clarify');
    expect(planRequest('My interview is next Friday at noon').kind).toBe('chat');
    expect(planRequest('Schedule a reminder in 20 minutes')).toMatchObject({ kind: 'single', command: { kind: 'reminder' } });
  });
  it('never shifts a natural date across a DST gap or overlap', () => {
    const east = 'America/New_York';
    const phrase = 'Schedule interview tomorrow at ';
    expect(parseEventRequest(phrase + 'half past two am remind me half an hour before', new Date('2031-03-08T12:00:00Z'), east, connectionId)).toBeNull();
    expect(parseEventRequest(phrase + 'half past one am remind me half an hour before', new Date('2031-11-01T12:00:00Z'), east, connectionId)).toBeNull();
  });
});

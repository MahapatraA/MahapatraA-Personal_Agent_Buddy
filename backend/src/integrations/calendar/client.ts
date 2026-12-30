import { z } from 'zod';
import { HttpError } from '../../errors/http-error';
import type { GoogleConfig } from '../google/config';
import { GoogleOAuthClient } from '../google/oauth-client';
import { CALENDAR_SCOPE, CALENDAR_WRITE_SCOPE } from './config';
import { type EventInput, eventInput, validateEvent } from './event';

const id = z.string().min(1).max(1024);
const dateTime = z.iso.datetime({ offset: true });
const date = z.iso.date();
const eventTime = z.object({ date: date.optional(), dateTime: dateTime.optional() });
const rawEvent = z.object({ id, status: z.string().optional(), summary: z.string().optional(), start: eventTime.optional(), end: eventTime.optional() });
export const calendarEventSchema = z.strictObject({ id, title: z.string().max(200), start: z.string(), end: z.string(), allDay: z.boolean() });
export type CalendarEvent = z.infer<typeof calendarEventSchema>;
export const calendarPageSchema = z.strictObject({ items: z.array(calendarEventSchema).max(10), nextPageToken: z.string().nullable() });
export function validateWindow(from: Date, to: Date) {
  const duration = to.getTime() - from.getTime();
  if (!Number.isFinite(duration) || duration <= 0 || duration > 31 * 86400000) throw new HttpError(400, 'Choose an event window of up to 31 days.');
}
export type AlarmEventState = { id: string; state: 'cancelled' | 'untimed' | 'unavailable' } | { id: string; state: 'timed'; start: string };
export function alarmEventState(eventId: string, raw: unknown): AlarmEventState {
  const parsed = rawEvent.safeParse(raw);
  if (!parsed.success || parsed.data.id !== eventId) return { id: eventId, state: 'unavailable' };
  const event = parsed.data;
  if (event.status === 'cancelled') return { id: eventId, state: 'cancelled' };
  if (event.status !== 'confirmed' && event.status !== 'tentative') return { id: eventId, state: 'unavailable' };
  if (event.start?.dateTime && !event.start.date && Number.isFinite(Date.parse(event.start.dateTime)))
    return { id: eventId, state: 'timed', start: new Date(event.start.dateTime).toISOString() };
  if (event.start?.date && !event.start.dateTime) return { id: eventId, state: 'untimed' };
  return { id: eventId, state: 'unavailable' };
}
export class CalendarClient extends GoogleOAuthClient {
  constructor(cfg: GoogleConfig, fetcher: typeof fetch = fetch, private readonly writeAccess = false) {
    super(cfg, writeAccess ? CALENDAR_WRITE_SCOPE : CALENDAR_SCOPE, fetcher);
  }
  async create(access: string, approvalId: string, event: EventInput, now = new Date(), signal?: AbortSignal) {
    if (!this.writeAccess) throw new HttpError(403, 'Calendar write authorization required.');
    const input = eventInput.parse(event);
    validateEvent(input, now);
    // Google permits lowercase base32hex IDs. UUID hex is a subset; reuse the same ID for this approval.
    const id = z.uuid().parse(approvalId).replace(/-/g, '');
    const raw = await this.request('https://www.googleapis.com/calendar/v3/calendars/primary/events?sendUpdates=none&fields=id,status', {
      method: 'POST', headers: { Authorization: 'Bearer ' + access, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, summary: input.title,
        start: { dateTime: input.start, timeZone: input.timezone }, end: { dateTime: input.end, timeZone: input.timezone },
        reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: input.reminderMinutes }] } })
    }, signal);
    if (!z.object({ id: z.literal(id), status: z.literal('confirmed') }).safeParse(raw).success)
      throw new HttpError(502, 'Calendar creation outcome could not be confirmed.');
    return approvalId;
  }
  async alarmState(access: string, eventId: string, signal?: AbortSignal): Promise<AlarmEventState> {
    id.parse(eventId);
    if (eventId === "." || eventId === "..") return {id:eventId,state:"unavailable"};
    try {
      const raw = await this.request('https://www.googleapis.com/calendar/v3/calendars/primary/events/' +
        encodeURIComponent(eventId) + '?fields=id,status,start(date,dateTime)',
        { method: 'GET', headers: { Authorization: 'Bearer ' + access } }, signal);
      return alarmEventState(eventId, raw);
    } catch { return { id: eventId, state: 'unavailable' }; }
  }
  async list(access: string, from: Date, to: Date, pageToken?: string, signal?: AbortSignal) {
    validateWindow(from, to);
    const params = new URLSearchParams({ timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: 'true', orderBy: 'startTime',
      showDeleted: 'false', maxResults: '10', fields: 'items(id,status,summary,start(date,dateTime),end(date,dateTime)),nextPageToken' });
    if (pageToken) params.set('pageToken', pageToken);
    const raw = await this.request('https://www.googleapis.com/calendar/v3/calendars/primary/events?' + params,
      { method: 'GET', headers: { Authorization: 'Bearer ' + access } }, signal);
    const parsed = z.object({ items: z.array(rawEvent).max(10).optional(), nextPageToken: z.string().min(1).max(2048).optional() }).safeParse(raw);
    if (!parsed.success) throw new HttpError(502, 'Unexpected Calendar response.');
    const items: CalendarEvent[] = [];
    for (const event of parsed.data.items ?? []) {
      if (event.status === 'cancelled') continue;
      const allDay = !!event.start?.date;
      const start = allDay ? event.start?.date : event.start?.dateTime;
      const end = allDay ? event.end?.date : event.end?.dateTime;
      if (!start || !end || Date.parse(end) <= Date.parse(start) ||
          (allDay && (!!event.start?.dateTime || !!event.end?.dateTime)) ||
          (!allDay && (!!event.start?.date || !!event.end?.date))) throw new HttpError(502, 'Unexpected Calendar event time.');
      items.push({ id: event.id, title: (event.summary ?? '').slice(0, 200), start, end, allDay });
    }
    return { items, nextPageToken: parsed.data.nextPageToken ?? null };
  }
}

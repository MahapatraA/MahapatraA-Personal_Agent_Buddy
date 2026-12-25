import { z } from 'zod';
import { HttpError } from '../../errors/http-error';
import type { GoogleConfig } from '../google/config';
import { GoogleOAuthClient } from '../google/oauth-client';
import { CALENDAR_SCOPE } from './config';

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
export class CalendarClient extends GoogleOAuthClient {
  constructor(cfg: GoogleConfig, fetcher: typeof fetch = fetch) { super(cfg, CALENDAR_SCOPE, fetcher); }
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

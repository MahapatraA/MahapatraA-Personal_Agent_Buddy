import { z } from 'zod';
import { validTimezone, localDate } from '../../briefings/schedule';
import { HttpError } from '../../errors/http-error';

export const eventInput = z.strictObject({
  title: z.string().trim().min(1).max(120).refine(s => !/[\p{Cc}\p{Cf}]/u.test(s)),
  start: z.iso.datetime(), end: z.iso.datetime(),
  timezone: z.string().max(100).refine(validTimezone),
  reminderMinutes: z.number().int().min(0).max(10080),
  connectionId: z.uuid()
});
export type EventInput = z.infer<typeof eventInput>;

// Validate again at approval and immediately before insertion.
export function validateEvent(event: EventInput, now: Date) {
  const start = Date.parse(event.start), end = Date.parse(event.end);
  if (start - event.reminderMinutes * 60000 <= now.getTime() ||
      start - now.getTime() > 366 * 86400000 || end - start < 60000 || end - start > 8 * 3600000)
    throw new HttpError(400, 'Choose a future event and reminder within one year (duration 1–480 minutes).');
}
function wallParts(zone: string, time: Date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric',
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(time).map(x => [x.type, x.value]));
  return p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute;
}
export function resolveWallTime(day: string, hour: number, minute: number, zone: string): Date | null {
  const target = day + 'T' + String(hour).padStart(2, '0') + ':' + String(minute).padStart(2, '0');
  const utc = Date.parse(target + ':00Z');
  if (!Number.isFinite(utc) || new Date(utc).toISOString().slice(0, 16) !== target) return null;
  const candidates = new Set<number>();
  for (const delta of [-2, -1, 0, 1, 2]) {
    const sample = utc + delta * 86400000;
    const offset = Date.parse(wallParts(zone, new Date(sample)) + ':00Z') - sample;
    const candidate = utc - offset;
    if (wallParts(zone, new Date(candidate)) === target) candidates.add(candidate);
  }
  // Reject missing or repeated wall times rather than silently moving an event.
  return candidates.size === 1 ? new Date([...candidates][0]) : null;
}
export const eventRequest = /^(?:please )?(?:(?:schedule|create|add|book) (?:an? (?:calendar )?event(?: (?:called|for))? |my )?|(?:i want to (?:do|schedule|attend)) )/i;
export function parseEventRequest(text: string, now: Date, timezone: string, connectionId: string): EventInput | null {
  if (!validTimezone(timezone) || !eventRequest.test(text)) return null;
  const rest = text.replace(eventRequest, '');
  const match = /^(.{1,120}?)(?: (today|tomorrow|\d{4}-\d{2}-\d{2}))? at (\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?: for (\d{1,3}) (?:minutes?|mins?))?[, ]+remind me (?:before (\d{1,5}) (?:minutes?|mins?)|(\d{1,5}) (?:minutes?|mins?) before)$/i.exec(rest);
  if (!match) return null;
  const [, title, day, hourText, minuteText, ampm, duration, before, after] = match;
  if (/\b(?:and then|then|invite|send|delete|edit|cancel|ignore)\b/i.test(title) || /https?:|["\n]/i.test(title)) return null;
  let hour = Number(hourText), minute = Number(minuteText ?? 0);
  if (minute > 59 || (ampm ? hour < 1 || hour > 12 : hour > 23 || minuteText === undefined)) return null;
  if (ampm) hour = hour % 12 + (ampm.toLowerCase() === 'pm' ? 12 : 0);
  const today = localDate(timezone, now);
  const date = day?.toLowerCase() === 'tomorrow' ? new Date(Date.parse(today + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10) :
    !day || day.toLowerCase() === 'today' ? today : day;
  const start = resolveWallTime(date, hour, minute, timezone);
  if (!start) return null;
  const parsed = eventInput.safeParse({ title, timezone, start: start.toISOString(), end: new Date(+start + Number(duration ?? 30) * 60000).toISOString(),
    reminderMinutes: Number(before ?? after), connectionId });
  if (!parsed.success) return null;
  try { validateEvent(parsed.data, now); return parsed.data; } catch { return null; }
}

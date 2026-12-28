import { z } from 'zod';
import { validTimezone } from '../../briefings/schedule';
import { calendarDayPattern, normalizeDateOrder, normalizeNamedDate, resolveCalendarDay } from './date-time';
import { normalizeEventSpeech } from './event-speech';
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
export const manualEventInput = z.strictObject({
  title: eventInput.shape.title,
  date: z.iso.date(),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  timezone: eventInput.shape.timezone,
  durationMinutes: z.number().int().min(1).max(480),
  reminderMinutes: eventInput.shape.reminderMinutes
});
export type ManualEventInput = z.infer<typeof manualEventInput>;
export function buildManualEvent(input: ManualEventInput, connectionId: string, now: Date): EventInput {
  const [hour, minute] = input.time.split(':').map(Number);
  const start = resolveWallTime(input.date, hour, minute, input.timezone);
  if (!start) throw new HttpError(400, 'Choose an unambiguous local date and time.');
  const event = eventInput.parse({ title: input.title, start: start.toISOString(),
    end: new Date(+start + input.durationMinutes * 60000).toISOString(), timezone: input.timezone,
    reminderMinutes: input.reminderMinutes, connectionId });
  validateEvent(event, now);
  return event;
}
export const eventRequest = /^(?:please )?(?:(?:schedule|create|add|book) (?:an? (?:calendar )?event(?: (?:called|for))? |my )?|(?:i want to (?:do|schedule|attend)) )/i;
// A declarative event plus an explicit reminder is an action request, not a
// bare statement about the user's schedule. Preserve the title as user text.
export function normalizeEventRequest(text: string): string {
  // Normalize only explicit event verbs, not generic reminders or arbitrary chat.
  text = text.replace(/^(?:please )?(?:i want to )?(?:arrange|set up) (?=(?:an? |the |my )?(?:(?:calendar )?event|meeting|interview|appointment|assessment|oa)\b)/i, 'Schedule ');
  if (/^(?:please )?(?:schedule|create|add|book) (?:an? |the )?(?:generic )?reminder\b/i.test(text)) return text;
  if (!eventRequest.test(text) && (!/^(?:please )?(?:i have |my )/i.test(text) || !/\bremind me\b/i.test(text))) return text;
  text = normalizeDateOrder(normalizeNamedDate(normalizeEventSpeech(text)))
    .replace(new RegExp(' (?:on|for) (' + calendarDayPattern + ')(?=$|[ ,])', 'i'), ' $1')
    .replace(/,? +and remind me (?=(?:before \d{1,5} (?:minutes?|mins?|hours?|hrs?)|\d{1,5} (?:minutes?|mins?|hours?|hrs?) before)$)/i, ' remind me ');
  const m = new RegExp('^(?:please )?(?:i have (?:an? |my )?|my )(.{1,120}?) (?:is )?(' + calendarDayPattern + ') at (.+?)(?:,? (?:and )?remind me)(?: (.*))?$', 'i').exec(text);
  return m ? 'Schedule ' + m[1] + ' ' + m[2] + ' at ' + m[3] + ' remind me' + (m[4] ? ' ' + m[4] : '') : text;
}
export function parseEventRequest(text: string, now: Date, timezone: string, connectionId: string): EventInput | null {
  if (!validTimezone(timezone) || text.length > 350 || /[\p{Cc}\p{Cf}]/u.test(text)) return null;
  const normalized = normalizeEventRequest(text);
  if (!eventRequest.test(normalized)) return null;
  const rest = normalized.replace(eventRequest, '');
  const match = new RegExp('^(.{1,120}?) (' + calendarDayPattern + ') at (\\d{1,2})(?::(\\d{2}))?\\s*(am|pm)?(?: for (\\d{1,3}) (minutes?|mins?|hours?|hrs?))?[, ]+remind me (?:before (\\d{1,5}) (minutes?|mins?|hours?|hrs?)|(\\d{1,5}) (minutes?|mins?|hours?|hrs?) before)$', 'i').exec(rest);
  if (!match) return null;
  const [, title, day, hourText, minuteText, ampm, duration, durationUnit, before, beforeUnit, after, afterUnit] = match;
  if (/\b(?:and then|then|invite|send|delete|edit|cancel|ignore|dial|call|submit|apply|search|confirm|approve|remind|at)\b/i.test(title) || /https?:|["\n]/i.test(title) || /\b(?:after|before|this|next|last|in|on|at)\s*$/i.test(title)) return null;
  // A date outside the grammar must never be swallowed by the title
  // (for example, interpreting "after tomorrow" as tomorrow).
  const unresolvedDay = /\b(?:yesterday|today|tomorrow|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|(?:next|this|last) (?:week|month|weekend|year)|day after|in \d+ (?:days?|weeks?))\b/i;
  const unresolvedDate = /\b\d{1,4}[./-]\d{1,2}(?:[./-]\d{1,4})?\b/;
  const unresolvedMonth = /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b(?:\s+\d{1,2}(?:st|nd|rd|th)?)?$/i;
  if (unresolvedDay.test(title) || unresolvedDate.test(title) ||
      (unresolvedMonth.test(title) || /\b(?:mon|tue|wed|thu|fri|sat|sun)\.?$/i.test(title))) return null;
  let hour = Number(hourText), minute = Number(minuteText ?? 0);
  if (minute > 59 || (ampm ? hour < 1 || hour > 12 : hour > 23 || minuteText === undefined)) return null;
  if (ampm) hour = hour % 12 + (ampm.toLowerCase() === 'pm' ? 12 : 0);
  const date = resolveCalendarDay(day, now, timezone);
  if (!date) return null;
  const start = resolveWallTime(date, hour, minute, timezone);
  if (!start) return null;
  const parsed = eventInput.safeParse({ title, timezone, start: start.toISOString(), end: new Date(+start + Number(duration ?? 30) * (/^h/i.test(durationUnit ?? '') ? 60 : 1) * 60000).toISOString(),
    reminderMinutes: Number(before ?? after) * (/^(?:hours?|hrs?)$/i.test(beforeUnit ?? afterUnit) ? 60 : 1), connectionId });
  if (!parsed.success) return null;
  try { validateEvent(parsed.data, now); return parsed.data; } catch { return null; }
}

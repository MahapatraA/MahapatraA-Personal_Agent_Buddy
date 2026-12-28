import { randomUUID } from 'node:crypto';
import { validTimezone } from '../briefings/schedule';
import { parseEventRequest, type EventInput } from '../integrations/calendar/event';

export interface LockedTools { web: boolean; calendar: boolean; timezone: string }
export const noLockedTools: LockedTools = { web: false, calendar: false, timezone: 'UTC' };
export const validLockedTools = (tools: LockedTools) => validTimezone(tools.timezone);
export const cleanCommand = (text: string) => text.trim().replace(/^(?:hey[ ,]+)?buddy[,: ]+/i, '').replace(/[.!?]+$/, '').trim();
export const eventConfirmation = (text: string) => /^(?:confirm(?: the)? event|yes confirm(?: the)? event)$/i.test(cleanCommand(text));
export const eventCancellation = (text: string) => /^(?:cancel(?: the)? event|no|cancel|do not create(?: the)? event)$/i.test(cleanCommand(text));
export const isEventRequest = (text: string) => /^(?:(?:can|could|would) you )?(?:please )?(?:(?:schedule|create|add|book)\b|i (?:have|want to (?:do|schedule|attend))\b|my\b)/i.test(cleanCommand(text)) &&
  /\b(?:remind me|calendar event)\b/i.test(text);
const small = ['zero','one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve','thirteen','fourteen','fifteen','sixteen','seventeen','eighteen','nineteen'];
const tens = ['','','twenty','thirty','forty','fifty','sixty','seventy','eighty','ninety'];
function spokenNumber(value: string): number | null {
  const words = value.toLowerCase().replace(/-/g, ' ').split(/\s+/);
  if (words.length === 1 && small.includes(words[0])) return small.indexOf(words[0]);
  const ten = tens.indexOf(words[0]);
  if (ten >= 2 && (words.length === 1 || (words.length === 2 && small.indexOf(words[1]) > 0 && small.indexOf(words[1]) < 10)))
    return ten * 10 + (words.length === 2 ? small.indexOf(words[1]) : 0);
  return null;
}
export function normalizeLockedEvent(text: string): string {
  const number = '(?:' + [...small, ...tens.filter(Boolean)].join('|') + ')(?:[ -](?:' + small.slice(1,10).join('|') + '))?';
  const hour = '(?:' + small.slice(1,13).join('|') + ')';
  return cleanCommand(text).replace(/^(?:(?:can|could|would) you )?(?:please )?/i, '')
    .replace(/\s+and remind me /i, ' remind me ')
    .replace(/\b([ap])\s*\.?\s*m\.?(?=\s|,|$)/gi, '$1m')
    .replace(new RegExp('\\bat (' + hour + ') (' + number + ') (am|pm)\\b', 'gi'), (all, hourWord, minuteWord, period) => {
      const h = spokenNumber(hourWord), m = spokenNumber(minuteWord);
      return h === null || m === null || m > 59 ? all : 'at ' + h + ':' + String(m).padStart(2, '0') + ' ' + period;
    })
    .replace(new RegExp('\\b(at) (' + number + ') (am|pm)\\b', 'gi'), (all, prefix, value, period) => {
      const n = spokenNumber(value); return n === null ? all : prefix + ' ' + n + ' ' + period;
    })
    .replace(new RegExp('\\b(' + number + ') (minutes?|mins?|hours?|hrs?)\\b', 'gi'), (all, value, unit) => {
      const n = spokenNumber(value); return n === null ? all : n + ' ' + unit;
    });
}
export function parseLockedEvent(text: string, now: Date, timezone: string, connectionId: string): EventInput | null {
  if (!isEventRequest(text)) return null;
  // An explicit date and reminder are required for a locked-screen write.
  const normalized = normalizeLockedEvent(text);
  if (!/\b(?:today|tomorrow|\d{4}-\d{2}-\d{2}|\d{1,2}(?:st|nd|rd|th)? [a-z]+ \d{4}|[a-z]+ \d{1,2}(?:st|nd|rd|th)?,? \d{4})\s+at\b/i.test(normalized)) return null;
  return parseEventRequest(normalized, now, timezone, connectionId);
}
export interface PendingVoiceEvent { event: EventInput; requestId: string; expires: number }
export function pendingVoiceEvent(event: EventInput, now: number, leaseExpiry: number): PendingVoiceEvent {
  return { event, requestId: randomUUID(), expires: Math.min(leaseExpiry, now + 90_000) };
}
export function eventPreview(event: EventInput): string {
  const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: event.timezone, dateStyle: 'full', timeStyle: 'short' });
  const duration = (Date.parse(event.end) - Date.parse(event.start)) / 60000;
  return 'Create ' + event.title + ' on ' + fmt.format(new Date(event.start)) + ' in ' + event.timezone + ', for ' + duration +
    ' minutes, with a Calendar reminder and Buddy alarm ' + event.reminderMinutes + ' minutes before, at ' + fmt.format(new Date(Date.parse(event.start) - event.reminderMinutes * 60000)) + '? Say confirm event, or cancel event.';
}
export interface LockedReply { reply: string; confirmationRequired?: true; alarm?: { eventId: string; start: number; at: number } }

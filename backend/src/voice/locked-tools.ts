import type { RecurringRule } from '../agents/recurring-alarm';
import { randomUUID } from 'node:crypto';
import { validTimezone } from '../briefings/schedule';
import { calendarDayPattern } from '../integrations/calendar/date-time';
import { normalizeEventSpeech } from '../integrations/calendar/event-speech';
import { normalizeEventRequest, parseEventRequest, type EventInput } from '../integrations/calendar/event';

export interface LockedTools { web: boolean; calendar: boolean; reminders?: boolean; recurringAlarms?: boolean; timezone: string }
export const noLockedTools: LockedTools = { web: false, calendar: false, timezone: 'UTC' };
export const validLockedTools = (tools: LockedTools) => validTimezone(tools.timezone) && (!tools.recurringAlarms || tools.reminders === true);
export const cleanCommand = (text: string) => text.trim().replace(/^(?:hey[ ,]+)?buddy[,: ]+/i, '').replace(/[.!?]+$/, '').trim();
export const eventConfirmation = (text: string) => /^(?:confirm(?: the)? event|yes confirm(?: the)? event)$/i.test(cleanCommand(text));
export const eventCancellation = (text: string) => /^(?:cancel(?: the)? event|no|cancel|do not create(?: the)? event)$/i.test(cleanCommand(text));
export const isEventRequest = (text: string) => /^(?:(?:can|could|would) you )?(?:please )?(?:(?:schedule|create|add|book)\b|i (?:have|want to (?:do|schedule|attend))\b|my\b)/i.test(cleanCommand(text)) &&
  /\b(?:remind me|calendar event)\b/i.test(text);
export function normalizeLockedEvent(text: string): string {
  return normalizeEventSpeech(cleanCommand(text).replace(/^(?:(?:can|could|would) you )?(?:please )?/i, ''));
}
export function parseLockedEvent(text: string, now: Date, timezone: string, connectionId: string): EventInput | null {
  if (!isEventRequest(text)) return null;
  // An explicit date and reminder are required for a locked-screen write.
  const normalized = normalizeEventRequest(normalizeLockedEvent(text));
  if (!new RegExp(' ' + calendarDayPattern + ' at ', 'i').test(normalized)) return null;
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
export const reminderConfirmation = (text: string) => /^(?:confirm(?: the)? (?:alarm|reminder))$/i.test(cleanCommand(text));
export interface LockedReply { reply: string; requiresUnlock?: true; confirmationRequired?: true; reminderConfirmationRequired?: true; standaloneAlarm?: { id: string; title: string; at: number; recurrence?:RecurringRule }; alarm?: { eventId: string; start: number; at: number } }

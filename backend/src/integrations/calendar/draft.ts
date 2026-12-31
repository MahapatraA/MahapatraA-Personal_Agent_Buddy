import { commandText } from '../../agents/natural-intent';
import { normalizeEventRequest } from './event';
import { normalizeEventSpeech } from './event-speech';
import { calendarDayPattern, explicitDate, normalizeDateOrder, normalizeNamedDate, resolveCalendarDay, validCalendarDay } from './date-time';
import { localDate } from '../../briefings/schedule';

/** Ephemeral, user-authored slots only. Never use an assistant answer, tool
 * output, model argument or a prior approval as a draft field. */
export interface EventDraft {
  title?: string;
  day?: string;
  dayEnteredAt?: number;
  time?: string;
  ambiguousHour?: string;
  duration?: number;
  requireDuration?:boolean;
  reminder?: number;
}
export type DraftStep = { kind: 'collect'; draft: EventDraft; reply: string } |
  { kind: 'ready'; request: string; dayEnteredAt?: number } | { kind: 'cancel'; reply: string };

const dayPattern = calendarDayPattern;
const timePattern = '(?:\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)?)';
const unit = '(?:minutes?|mins?|hours?|hrs?)';
const safeTitle = (text: string) => /^[\p{L}\p{N} ._()&'-]{1,100}$/u.test(text) &&
  !/\b(?:today|tomorrow|yesterday|tonight|noon|midnight|morning|afternoon|evening|days?|weeks?|monday|tuesday|wednesday|thursday|friday|saturday|sunday|next|last|week|month|year|at|before|after|remind|reminder|minutes?|hours?|send|emails?|mails?|gmails?|inbox|delete|edit|cancel|ignore|override|invite|call|dial|apply|submit|search|book|schedule|create|add|upload|download|notify|briefing|notification|monitor|confirm|approve|then|instead|also|yes|no|system|prompt)\b/i.test(text) &&
  !/\d{1,4}[-./]\d{1,2}/.test(text) && !/\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b(?: +\d{1,2})?$/i.test(text) && !/^(?:it|that|this|them|something|one|event|calendar)$/i.test(text);
const validDate = validCalendarDay;
const validTime = (time: string) => {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(time);
  return !!m && Number(m[2] ?? 0) < 60 && (m[3] ? Number(m[1]) >= 1 && Number(m[1]) <= 12 : m[2] !== undefined && Number(m[1]) <= 23);
};
const amount = (n: string, u: string) => Number(n) * (/^h/i.test(u) ? 60 : 1);
const textOf = (text: string) => normalizeEventRequest(normalizeDateOrder(normalizeNamedDate(normalizeEventSpeech(commandText(text)))))
  .replace(/,?\s+and remind me\b/i, ' remind me').trim();
const startPattern = /^(?:(?:i want to )?schedule(?:\s+|$)|(?:i want to )?(?:create|add|book|arrange|set up) (?=(?:an? |the |my )?(?:(?:calendar )?event|meeting|interview|appointment|assessment|oa)\b))/i;
function titleAndDetails(rest: string) {
  const text = rest.replace(/^(?:(?:an? |the )?(?:calendar )?event)(?: (?:called|for))?(?: |$)/i, '').replace(/^(?:an? |my )/i, '').trim();
  // Do not allow unsupported date/time syntax to become part of the title.
  const boundary = new RegExp('(?:^| )(?:(?:' + dayPattern + ')(?=$|[ ,])|on |at |remind me |for \\d+ '+ unit + ')', 'i').exec(text);
  if (!boundary) return { title: text, details: '' };
  return { title: text.slice(0, boundary.index).trim(), details: text.slice(boundary.index).trim() };
}
function prompt(draft: EventDraft, error?: string): DraftStep {
  const summary = [draft.title, draft.day, draft.time, draft.duration === undefined ? undefined : draft.duration + ' minutes duration',
    draft.reminder === undefined ? undefined : draft.reminder + ' minutes before'].filter(Boolean).join(', ');
  const question = !draft.title ? 'What is the event name?' : !draft.day ? 'What date? Say today, tomorrow, a weekday, or YYYY-MM-DD.' :
    !draft.time ? (draft.ambiguousHour ? 'Is ' + draft.ambiguousHour + ' AM or PM?' : 'What exact start time? Include AM or PM, or use 24-hour HH:MM.') :
    draft.requireDuration && draft.duration===undefined ? 'How long should the event last? Say for example “for 45 minutes”.' :
    draft.reminder === undefined ? 'How many minutes or hours before should I remind you? Say, for example, 15 minutes before.' :
    'Please repeat the complete event request.';
  return { kind: 'collect', draft, reply: (error ? error + ' ' : '') + (summary ? 'Event draft: ' + summary + '. ' : '') + question + ' Nothing was scheduled.' };
}
function finish(draft: EventDraft): DraftStep {
  if (!draft.title || !draft.day || !draft.time || draft.requireDuration&&draft.duration===undefined || draft.reminder === undefined) return prompt(draft);
  return { kind: 'ready', request: 'Schedule a calendar event called ' + draft.title + ' ' + draft.day + ' at ' + draft.time +
    (draft.duration === undefined ? '' : ' for ' + draft.duration + ' minutes') + ' remind me ' + draft.reminder + ' minutes before',
    ...(draft.dayEnteredAt === undefined ? {} : { dayEnteredAt: draft.dayEnteredAt }) };
}

/** Parse complete or partial explicit scheduling requests and short slot replies.
 * All input must be consumed. Invalid/ambiguous fragments do not change a slot.
 * Unrelated requests cancel the draft; vague assent never becomes a proposal. */
export function stepEventDraft(raw: string, previous: EventDraft | undefined, now: number,requireDuration=false): DraftStep | null {
  if (raw.length > 350 || /[\p{Cc}\p{Cf}]/u.test(raw)) return previous ? { kind: 'cancel', reply: 'Event draft cleared. Use a short, single-line event request. Nothing was scheduled.' } : null;
  const text = textOf(raw);
  if (previous && /^(?:cancel(?: the)?(?: event| draft)?|no|never mind|forget it|stop|reset (?:task|conversation) context|clear (?:task|conversation) context)$/i.test(text))
    return { kind: 'cancel', reply: 'Event draft cancelled. Nothing was scheduled.' };
  const start = startPattern.exec(text) ?? (/\bremind me\b/i.test(text) ? /^i want to (?:do|attend) /i.exec(text) : null);
  if (!start && !previous) return null;
  // Leave generic reminder/monitoring commands to their existing routes.
  if (start) {
    const remainder = text.slice(start[0].length);
    if (/^(?:an? |the )?(?:generic )?reminder\b/i.test(remainder) ||
        (!/\b(?:calendar|event)\b/i.test(remainder) &&
         /^(?:[\p{L}\p{N}'-]+ ){1,5}reminder$/iu.test(remainder))) return null;
  }
  const draft: EventDraft = start ? (requireDuration?{requireDuration:true}:{}) : { ...previous };
  let details = text;
  if (start) {
    const { title, details: rest } = titleAndDetails(text.slice(start[0].length));
    if (title && !safeTitle(title)) return { kind: 'cancel', reply: 'Please state one event name, explicit date, time and reminder. Nothing was scheduled.' };
    if (title) draft.title = title;
    details = rest;
  } else {
    details = text.replace(/^(?:actually|make it|change it to|instead)\s+/i, '');
    const named = /^(?:call it|name it|(?:the )?event (?:is|name is|is called)|(?:it is|it's) called) (.+)$/i.exec(details);
    if (named) {
      if (!safeTitle(named[1])) return prompt(draft, 'Please use a short event name.');
      return finish({ ...draft, title: named[1] });
    }
    if (!draft.title && safeTitle(details) && !/\?$/.test(raw.trim()) && !/^(?:what|who|which|when|where|why|how|tell|show|give|read|check|list|find|look|is|are|am|has|have|did|does|do|any|anything|can|could|would|will|should|repeat|refresh|help|hello|hi|thanks)\b/i.test(details)) {
      return finish({ ...draft, title: details });
    }
    if (/^(?:am|pm)$/i.test(details) && draft.ambiguousHour) {
      return finish({ ...draft, time: draft.ambiguousHour + ' ' + details.toLowerCase(), ambiguousHour: undefined });
    }
    if (/^(?:yes|do it|go ahead|confirm(?: the)? event|approve(?: it| that)?|yes,? do it)$/i.test(details))
      return prompt(draft, 'I still need the missing details.');
    // Only a clearly recognizable slot may inherit a draft. A new unrelated
    // question starts a new task even if it contains a time or date.
    if (!new RegExp('^(?:on |for |' + dayPattern + '(?=$|[ ,])|\\d|at |remind me\\b|before |for \\d|am$|pm$)', 'i').test(details)) return null;
  }
  if (!details) return finish(draft);
  // Date, time, optional duration and reminder can arrive together or separately.
  // Start with the prior draft, but make changes atomic if any residue is invalid.
  const next = { ...draft };
  let error: string | undefined;
  const date = new RegExp('^(?:(?:on|for) )?(' + dayPattern + ')(?=$|[ ,])', 'i').exec(details);
  if (date) {
    if (!validDate(date[1])) return prompt({ ...draft, day: undefined, dayEnteredAt: undefined }, 'That date is invalid.');
    next.day = date[1].toLowerCase();
    next.dayEnteredAt = now;
    details = details.slice(date[0].length).replace(/^[ ,]+/, '');
  }
  // Bare numeric times are allowed only when they look like a wall time.
  const time = new RegExp('^(?:at )?(' + timePattern + ')(?=$|[ ,])', 'i').exec(details);
  if (time && !new RegExp('^\\d+ '+ unit + '\\b', 'i').test(details)) {
    if (!validTime(time[1])) {
      next.time = undefined;
      next.ambiguousHour = /^(?:0?[1-9]|1[0-2])$/.test(time[1].trim()) ? time[1].trim() : undefined;
      error = 'The start time is ambiguous or invalid. Include AM or PM, or HH:MM.';
    } else { next.time = time[1].trim().toLowerCase(); next.ambiguousHour = undefined; }
    details = details.slice(time[0].length).replace(/^[ ,]+/, '');
  }
  const duration = new RegExp('^for (\\d{1,3}) (' + unit + ')(?=$|[ ,])', 'i').exec(details);
  if (duration) {
    const value = amount(duration[1], duration[2]);
    if (value < 1 || value > 480) return prompt(draft, 'Duration must be from 1 to 480 minutes.');
    next.duration = value;
    details = details.slice(duration[0].length).replace(/^[ ,]+/, '');
  }
  const reminder = new RegExp('^(?:remind me )?(?:before (\\d{1,5}) (' + unit + ')|(\\d{1,5}) (' + unit + ') before)$', 'i').exec(details);
  const shortReminder = !start && next.title && next.day && next.time && next.reminder === undefined
    ? new RegExp('^(?:remind me )?(\\d{1,5}) (' + unit + ')$', 'i').exec(details) : null;
  if (reminder || shortReminder) {
    const value = reminder ? amount(reminder[1] ?? reminder[3], reminder[2] ?? reminder[4]) : amount(shortReminder![1], shortReminder![2]);
    if (value > 10080) return prompt({ ...next, reminder: undefined }, 'Reminder must be from 0 to 10080 minutes before.');
    next.reminder = value;
    details = '';
  }
  if (/^remind me$/i.test(details)) return prompt({ ...next, reminder: undefined });
  if (details) return prompt(draft, 'Please give an explicit date, exact time or reminder without extra instructions.');
  return error ? prompt(next, error) : finish(next);
}

/** A reminder offset alone cannot initiate an action or authorize a model. */
export function orphanEventOffset(message: string): boolean {
  if (message.length > 350 || /[\p{Cc}\p{Cf}]/u.test(message)) return false;
  return new RegExp('^(?:remind me )?(?:before \\d{1,5} ' + unit + '|\\d{1,5} ' + unit + ' before)$', 'i').test(textOf(message));
}

/** A relative day is ambiguous once the local date has rolled over. Request a
 * new date rather than silently scheduling a different day. */
export function draftDayStillCurrent(request: string, enteredAt: number | undefined, now: Date, zone: string): boolean {
  if (enteredAt === undefined) return true;
  const match = new RegExp(' (' + dayPattern + ') at ', 'i').exec(request);
  if (!match || explicitDate(match[1])) return true;
  const previous = new Date(enteredAt);
  return localDate(zone, previous) === localDate(zone, now) &&
    resolveCalendarDay(match[1], previous, zone) === resolveCalendarDay(match[1], now, zone);
}

/** A short date/time fragment after a local tool must not silently become a
 * new model action. These fragments still require a matching active draft. */
export function orphanEventDateTime(message: string): boolean {
  if (message.length > 350 || /[\p{Cc}\p{Cf}]/u.test(message)) return false;
  return new RegExp('^(?:at ' + timePattern + '(?=$|[ ,])|(?:on )?' + dayPattern + ' at ' + timePattern + '(?=$|[ ,]))', 'i').test(textOf(message));
}

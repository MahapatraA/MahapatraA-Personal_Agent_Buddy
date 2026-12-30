import { commandText } from './natural-intent';
import { normalizeEventSpeech } from '../integrations/calendar/event-speech';
import { calendarDayPattern, normalizeNamedDate, normalizeDateOrder, resolveCalendarDay, explicitDate, validCalendarDay } from '../integrations/calendar/date-time';
import { resolveWallTime } from '../integrations/calendar/event';
import { recurringClock } from './recurring-alarm';
import { localDate, validTimezone } from '../briefings/schedule';

export const REMINDER_MAX_MS = 30 * 86400000;
const prefix = /^(?:remind me to |(?:set|create|schedule) (?:an? )?(?:buddy |device |ringing )?(?:alarm|reminder)(?: (?:called|for))?(?: |$))/i;
const bare = new RegExp('^remind me (?=(?:in |at |' + calendarDayPattern + '(?=$| )))', 'i');
const clockPattern = '(?:\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)?)';
// Construct separately so no optional day can consume an ambiguous clock.
const whenPattern = new RegExp('^(?:in \\d{1,5} (?:minutes?|mins?|hours?|hrs?)|(?:(?:' + calendarDayPattern + ') )?at ' + clockPattern + ')$', 'i');
const normalize = (s: string) => normalizeDateOrder(normalizeNamedDate(normalizeEventSpeech(commandText(s)))).trim();
const titleOk = (s: string) => !!s && s.length <= 100 && /^[\p{L}\p{N} ._()&'’-]+$/u.test(s) &&
  !/\b(?:then|also|ignore|override|system|prompt|approve|confirm|cancel|delete|schedule|create|remind|alarm|before|after|today|tomorrow|at|minutes?|hours?|days?|weeks?)\b/i.test(s);
export type ReminderDraft = { title: string; day?: string; dayEnteredAt?: number; ambiguousHour?: string; recurrenceDays?:number[] };
export type ReminderStep = { kind: 'collect'; draft: ReminderDraft; reply: string } | { kind: 'ready'; title: string; when: string; dayEnteredAt?: number; recurrenceDays?:number[] } | { kind: 'cancel'; reply: string };
const ask = (draft: ReminderDraft, error = ''): ReminderStep => ({ kind: 'collect', draft, reply: (error ? error + ' ' : '') + 'Reminder: ' + draft.title + '. ' +
  (draft.ambiguousHour ? 'Is ' + draft.ambiguousHour + ' AM or PM?' : draft.day ? 'What time on ' + draft.day + '? Include AM or PM, or HH:MM.' : 'When should the alarm ring? Say in 20 minutes, tomorrow at 10 AM, or an exact date and time.') + ' Nothing was scheduled.' });
const cancel = (reply = 'Reminder draft cancelled. Nothing was scheduled.'): ReminderStep => ({ kind: 'cancel', reply });

const weekdays=['monday','tuesday','wednesday','thursday','friday','saturday','sunday'];
function recurrenceStep(text:string,previous:ReminderDraft|undefined):ReminderStep|null {
  const recurring=/\b(?:every|daily|weekdays|weekends|weekly)\b/i.test(text);
  const begin=/^(?:wake me up|remind me(?: to [\p{L}\p{N} ._()&'’-]+?)?|(?:set|create|schedule) (?:an? )?(?:buddy |device |ringing )?(?:alarm|reminder)(?: (?:called|for) [\p{L}\p{N} ._()&'’-]+?)?) +(?=(?:every|daily|weekdays|weekends|weekly)\b)/iu.exec(text);
  if(recurring && !begin && !previous?.recurrenceDays && /^(?:wake me up|remind me|set |create |schedule )/i.test(text))
    return cancel('Choose a daily or selected-weekday alarm, with a time after the repeat rule. Nothing was scheduled.');
  let draft=previous?.recurrenceDays?{...previous}:undefined;
  let detail=text;
  if(begin){
    const prefix=begin[0].trim();
    const title=/^wake me up$/i.test(prefix)?'Wake up':/^(?:remind me to |.*? (?:called|for) )(.+)$/i.exec(prefix)?.[1]??'Reminder';
    if(title!=='Wake up' && !titleOk(title))return cancel('Use a short alarm title. Nothing was scheduled.');
    const rest=text.slice(begin[0].length).trim();
    const split=/^(.*?)(?: at (.*))?$/i.exec(rest)!;
    const repeat=split[1]!.toLowerCase().trim();
    let days:number[];
    if(/^(?:every day|daily)$/.test(repeat))days=[1,2,3,4,5,6,7];
    else if(/^(?:every )?weekdays$/.test(repeat))days=[1,2,3,4,5];
    else if(/^(?:every )?weekends$/.test(repeat))days=[6,7];
    else {
      const names=repeat.replace(/^every /,'').split(/\s*,\s*|\s+and\s+/).map(v=>v.trim().replace(/s$/,''));
      if(!names.length||names.some(v=>!weekdays.includes(v)))return cancel('Choose every day, weekdays, weekends, or named weekdays. Nothing was scheduled.');
      days=[...new Set(names.map(v=>weekdays.indexOf(v)+1))].sort((a,b)=>a-b);
    }
    draft={title,recurrenceDays:days};
    detail=split[2]?'at '+split[2]:'';
  }
  if(!draft)return null;
  if(/^(?:cancel(?: (?:the )?(?:alarm|reminder|draft))?|never mind|forget it|stop|no)$/i.test(text))return cancel();
  if(!begin && /^(?:am|pm)$/i.test(detail) && draft.ambiguousHour)detail='at '+draft.ambiguousHour+' '+detail;
  if(!begin && !/^(?:at |\d|am$|pm$)/i.test(detail))return null;
  const time=recurringClock(detail);
  if(time)return {kind:'ready',title:draft.title,when:'at '+time,recurrenceDays:draft.recurrenceDays};
  const ambiguous=/^(?:at )?(\d{1,2})$/.exec(detail);
  return {kind:'collect',draft:{...draft,ambiguousHour:ambiguous?.[1]},reply:'Repeating alarm: '+draft.title+'. '+(ambiguous?'Is '+ambiguous[1]+' AM or PM?':'What time should it ring? Include AM or PM, or HH:MM.')+' Nothing was scheduled.'};
}

/** Recognize only explicit user-authored standalone alarm requests and bounded slot replies.
 * No model/tool output, calendar permission, or implicit confirmation is used. */
export function stepReminderDraft(raw: string, previous: ReminderDraft | undefined, now: number): ReminderStep | null {
  if (raw.length > 350 || /[\p{Cc}\p{Cf}]/u.test(raw)) return previous ? cancel() : null;
  let text = normalize(raw);
  const recurrence=recurrenceStep(text,previous);
  if(recurrence)return recurrence;
  if(previous?.recurrenceDays)previous=undefined;
  const reversed = /^remind me (.+?) to (.+)$/i.exec(text);
  if (reversed && whenPattern.test(reversed[1])) text = 'Remind me to ' + reversed[2] + ' ' + reversed[1];
  const start = prefix.exec(text) ?? bare.exec(text);
  if (!start && !previous) return null;
  if (!start && /^(?:cancel(?: (?:the )?(?:reminder|alarm|draft))?|never mind|forget it|stop|no)$/i.test(text)) return cancel();
  let draft: ReminderDraft = previous ? { ...previous } : { title: 'Reminder' };
  let detail = text;
  if (start) {
    let rest = text.slice(start[0].length).trim();
    if (!/^remind me to /i.test(text)) {
      if (/^\d{1,5} (?:minutes?|mins?|hours?|hrs?)$/i.test(rest)) rest = 'in ' + rest;
      else if (new RegExp('^' + clockPattern + '$', 'i').test(rest)) rest = 'at ' + rest;
    }
    const boundary = new RegExp('(?:^| )(?:(?:' + calendarDayPattern + ')(?=$| )|in |at )', 'i').exec(rest);
    const title = (boundary ? rest.slice(0, boundary.index) : rest).trim();
    detail = boundary ? rest.slice(boundary.index).trim() : '';
    if (title && !titleOk(title)) return cancel('Use one short reminder title and an exact future time. Nothing was scheduled.');
    if (/^remind me to /i.test(text) && !title) return cancel('Tell me what to remind you about and when. Nothing was scheduled.');
    draft = { title: title || 'Reminder' };
  } else {
    detail = text.replace(/^(?:actually|make it|change it to|instead) +/i, '');
    if (/^(?:yes|do it|go ahead|approve(?: it| that)?)$/i.test(detail)) return ask(draft, 'I still need a time.');
    if (draft.ambiguousHour && /^(?:am|pm)$/i.test(detail)) detail = 'at ' + draft.ambiguousHour + ' ' + detail;
    if (/^\d{1,2}(?::\d{2})?\s*(?:am|pm)?$/i.test(detail)) detail = 'at ' + detail;
    if (!new RegExp('^(?:in |at |' + calendarDayPattern + '(?=$| ))', 'i').test(detail)) return null;
  }
  if (!detail) return ask(draft);
  const day = new RegExp('^(' + calendarDayPattern + ')(?=$| )', 'i').exec(detail);
  if (day && !validCalendarDay(day[1])) return ask(draft, 'That date is invalid.');
  if (day) { draft.day = day[1].toLowerCase(); draft.dayEnteredAt = now; detail = detail.slice(day[0].length).trim(); if (!detail) return ask(draft); }
  const relative = /^in \d{1,5} (?:minutes?|mins?|hours?|hrs?)$/i.test(detail);
  if (relative && day) return ask(draft, 'Choose either a relative delay or a date and time.');
  if (!relative && draft.day) detail = draft.day + ' ' + detail;
  if (!whenPattern.test(detail)) return ask(draft, 'Use a single exact date/time or a delay.');
  const wall = /\bat (\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(detail);
  if (wall && !wall[2] && !wall[3]) return ask({ ...draft, ambiguousHour: wall[1], dayEnteredAt: draft.dayEnteredAt ?? now }, 'The hour needs AM or PM.');
  if (wall && (Number(wall[2] ?? 0) > 59 || (wall[3] ? Number(wall[1]) < 1 || Number(wall[1]) > 12 : Number(wall[1]) > 23))) return ask(draft, 'That time is invalid.');
  return { kind: 'ready', title: draft.title, when: detail.toLowerCase(), ...(relative ? {} : { dayEnteredAt: draft.dayEnteredAt }) };
}

export function resolveReminderTime(when: string, now: Date, zone: string, dayEnteredAt?: number): string | null {
  if (!validTimezone(zone) || !whenPattern.test(when)) return null;
  const relative = /^in (\d{1,5}) (minutes?|mins?|hours?|hrs?)$/i.exec(when);
  let at: Date | null;
  if (relative) at = new Date(+now + Number(relative[1]) * (/^h/i.test(relative[2]) ? 3600000 : 60000));
  else {
    const match = new RegExp('^(?:(' + calendarDayPattern + ') )?at (\\d{1,2})(?::(\\d{2}))?\\s*(am|pm)?$', 'i').exec(when);
    if (!match) return null;
    const [, day = 'today', h, m, period] = match;
    let hour = Number(h); const minutes = Number(m ?? 0);
    if (minutes > 59 || (period ? hour < 1 || hour > 12 : hour > 23 || m === undefined)) return null;
    if (period) hour = hour % 12 + (period.toLowerCase() === 'pm' ? 12 : 0);
    if (dayEnteredAt !== undefined && !explicitDate(day) && localDate(zone, new Date(dayEnteredAt)) !== localDate(zone, now)) return null;
    const date = resolveCalendarDay(day, now, zone);
    at = date ? resolveWallTime(date, hour, minutes, zone) : null;
  }
  return at && +at - +now >= 5000 && +at - +now <= REMINDER_MAX_MS ? at.toISOString() : null;
}

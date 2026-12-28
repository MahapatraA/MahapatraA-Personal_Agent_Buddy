import { z } from 'zod';
import { localDate } from '../../briefings/schedule';

const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const weekday = '(?:' + weekdays.join('|') + ')';
export const calendarDayPattern = '(?:day after tomorrow|today|tomorrow|(?:this |next )?' + weekday +
  '|in \\d{1,3} (?:days?|weeks?)|\\d{4}-\\d{2}-\\d{2})';
const relative = new RegExp('^' + calendarDayPattern + '$', 'i');
export const explicitDate = (day: string) => z.iso.date().safeParse(day).success;
export const validCalendarDay = (day: string) => /^\d/.test(day) ? explicitDate(day) : relative.test(day);

/** Do arithmetic on calendar dates, not elapsed hours, so DST transitions and
 * device zones cannot shift a relative date. Weeks run Monday through Sunday.
 * Bare weekdays mean the next occurrence strictly after today. */
export function resolveCalendarDay(day: string, now: Date, zone: string): string | null {
  const today = localDate(zone, now);
  if (explicitDate(day)) return day;
  if (!validCalendarDay(day)) return null;
  const key = day.toLowerCase();
  const midnight = Date.parse(today + 'T00:00:00Z');
  let offset: number;
  if (key === 'today') offset = 0;
  else if (key === 'tomorrow') offset = 1;
  else if (key === 'day after tomorrow') offset = 2;
  else {
    const interval = /^in (\d{1,3}) (days?|weeks?)$/.exec(key);
    if (interval) {
      offset = Number(interval[1]) * (interval[2].startsWith('week') ? 7 : 1);
      if (offset < 1 || offset > 366) return null;
    } else {
      const [modifier, name] = key.includes(' ') ? key.split(' ') : ['', key];
      const current = new Date(midnight).getUTCDay();
      const requested = weekdays.indexOf(name);
      if (requested < 0) return null;
      const delta = (requested + 6) % 7 - (current + 6) % 7;
      offset = modifier === 'this' ? delta : modifier === 'next' ? delta + 7 : ((requested - current + 7) % 7 || 7);
      if (offset < 0) return null;
    }
  }
  return new Date(midnight + offset * 86400000).toISOString().slice(0, 10);
}

const months = ['january','february','march','april','may','june','july','august','september','october','november','december'];
const month = '(' + months.join('|') + ')';
const ordinal = '(\\d{1,2})(?:st|nd|rd|th)?';
const iso = (year: string, name: string, day: string) => year + '-' + String(months.indexOf(name.toLowerCase()) + 1).padStart(2, '0') + '-' + day.padStart(2, '0');
/** Explicit named dates only: no guessing missing years or numeric formats. */
export function normalizeNamedDate(text: string): string {
  return text.replace(new RegExp('(^| )(?:(?:on|for) )?' + ordinal + ' ' + month + ' (\\d{4})(?=$|[ ,])', 'i'),
    (_all, prefix, day, name, year) => prefix + iso(year, name, day))
    .replace(new RegExp('(^| )(?:(?:on|for) )?' + month + ' ' + ordinal + ',? (\\d{4})(?=$|[ ,])', 'i'),
      (_all, prefix, name, day, year) => prefix + iso(year, name, day));
}


/** Accept a time followed by a date, with exactly the same wall-time rules. */
export function normalizeDateOrder(text: string): string {
  const time = '\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)?';
  return text.replace(new RegExp('(^| )at (' + time + ')[, ]+(?:on )?(' + calendarDayPattern + ')(?=$|[ ,])', 'i'),
    (_all, prefix, clock, day) => prefix + day + ' at ' + clock.trim())
    .replace(new RegExp('(' + calendarDayPattern + '), +at ', 'i'), '$1 at ');
}

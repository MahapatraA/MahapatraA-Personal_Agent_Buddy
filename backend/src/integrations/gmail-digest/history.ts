import { localDate } from '../../briefings/schedule';

export const MAX_HISTORY_DAYS = 366;
export type GmailHistory = { days: number } | { start: string; end?: string };
const isoDate = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date) &&
  Number.isFinite(Date.parse(date + 'T00:00:00Z')) && new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) === date;
const dayMs = 86400000;
export function parseHistorySuffix(raw: string): { rest: string; history: GmailHistory } | null {
  const range = / (?:from (\d{4}-\d{2}-\d{2}) (?:to|through) (\d{4}-\d{2}-\d{2})|between (\d{4}-\d{2}-\d{2}) and (\d{4}-\d{2}-\d{2})|on (\d{4}-\d{2}-\d{2})|since (\d{4}-\d{2}-\d{2}))$/i.exec(raw);
  if (range) {
    const start = range[1] ?? range[3] ?? range[5] ?? range[6];
    const end = range[2] ?? range[4] ?? range[5];
    if (!isoDate(start) || (end && (!isoDate(end) || end < start || Date.parse(end) - Date.parse(start) >= MAX_HISTORY_DAYS * dayMs))) return null;
    return { rest: raw.slice(0, range.index), history: { start, ...(end ? { end } : {}) } };
  }
  const rolling = / (?:(?:from|in|over) )?(?:the )?(?:last|past) (\d{1,3}) days?$/i.exec(raw);
  const days = Number(rolling?.[1]);
  return rolling && days >= 1 && days <= MAX_HISTORY_DAYS && days !== 7
    ? { rest: raw.slice(0, rolling.index), history: { days } } : null;
}

// First instant at or after the requested local date, even across a DST gap.
function boundary(day: string, zone: string) {
  const center = Date.parse(day + 'T00:00:00Z');
  let lo = center - 2 * dayMs, hi = center + 2 * dayMs;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (localDate(zone, new Date(mid)) < day) lo = mid;
    else hi = mid;
  }
  return new Date(hi);
}
export function historyWindow(history: GmailHistory, now: Date, zone: string) {
  if ('days' in history) {
    if (!Number.isInteger(history.days) || history.days < 1 || history.days > MAX_HISTORY_DAYS) return null;
    return { from: new Date(+now - history.days * dayMs), to: now, label: 'last ' + history.days + ' days' };
  }
  if (!isoDate(history.start) || (history.end && !isoDate(history.end))) return null;
  const last = history.end ?? localDate(zone, now);
  if (last < history.start || last > localDate(zone, now) ||
      Date.parse(last) - Date.parse(history.start) >= MAX_HISTORY_DAYS * dayMs) return null;
  const from = boundary(history.start, zone);
  const end = new Date(Date.parse(last) + dayMs).toISOString().slice(0, 10);
  const to = new Date(Math.min(+now, +boundary(end, zone)));
  if (+from >= +to || localDate(zone, from) !== history.start) return null;
  return { from, to, label: (history.end ? history.start + ' through ' + last : 'since ' + history.start) + ' (' + zone + ')' };
}

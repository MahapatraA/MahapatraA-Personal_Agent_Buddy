export function alarmTimes(start: string, minutes: number, now = Date.now()) {
  const event = Date.parse(start), at = event - minutes * 60000;
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 10080 || !Number.isFinite(event) ||
      at <= now || event - now > 366 * 86400000) throw Error('Choose a future event and reminder time within one year.');
  return { event, at };
}

export const STANDALONE_ALARM_PREFIX = 'buddy-reminder:';
export function standaloneAlarmTime(date: string, time: string, now = Date.now()): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw Error('Enter a date and 24-hour time.');
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  const nominal = Date.UTC(year, month - 1, day, hour, minute);
  const offsets = new Set([-86400000, 0, 86400000].map(delta => new Date(nominal + delta).getTimezoneOffset()));
  const candidates = [...offsets].map(offset => nominal + offset * 60000).filter(ms => {
    const d = new Date(ms);
    return d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day && d.getHours() === hour && d.getMinutes() === minute;
  });
  if (candidates.length !== 1) throw Error('That local time does not exist or is ambiguous. Choose another time.');
  const at = candidates[0]!;
  if (at - now < 5000 || at - now > 30 * 86400000) throw Error('Choose a future reminder time within 30 days.');
  return new Date(at).toISOString();
}
export function standaloneRegistration(items: { eventId: string; at: number; scheduled?: boolean; label?: string; ringing: boolean }[], id: string, title: string, at: number) {
  return items.some(item => item.eventId === STANDALONE_ALARM_PREFIX + id && item.label === title && item.at === at && item.scheduled === true && !item.ringing);
}

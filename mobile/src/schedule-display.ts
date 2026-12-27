export const deviceTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
export function validScheduleTimezone(zone: string): boolean {
  try { new Intl.DateTimeFormat('en', { timeZone: zone }).format(); return !!zone.trim(); } catch { return false; }
}
export function wallTimeLabel(time: string): string {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return 'Enter a valid time';
  const [hour, minute] = time.split(':').map(Number);
  return (hour % 12 || 12) + ':' + String(minute).padStart(2, '0') + (hour < 12 ? ' AM' : ' PM');
}
export function nextRunLabel(iso: string, zone: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(+date)) return 'Unavailable';
  const local = date.toLocaleString();
  if (!validScheduleTimezone(zone) || zone === deviceTimezone()) return local + ' (device time)';
  return local + ' (device time); ' + date.toLocaleString(undefined, { timeZone: zone }) + ' (' + zone + ')';
}

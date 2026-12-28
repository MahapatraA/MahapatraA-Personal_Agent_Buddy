export function alarmTimes(start: string, minutes: number, now = Date.now()) {
  const event = Date.parse(start), at = event - minutes * 60000;
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 10080 || !Number.isFinite(event) ||
      at <= now || event - now > 366 * 86400000) throw Error('Choose a future event and reminder time within one year.');
  return { event, at };
}

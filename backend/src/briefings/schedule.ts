/** Resolve local wall time using IANA zones. On DST overlap choose first occurrence;
 * on gap choose the next valid local minute. Never generate two briefings for one local date. */
export function validTimezone(zone: string) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); return true; } catch { return false; }
}
function formatter(zone: string) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
}
function parts(f: Intl.DateTimeFormat, d: Date) {
  const p = Object.fromEntries(f.formatToParts(d).map(x => [x.type, x.value]));
  return { date: p.year + '-' + p.month + '-' + p.day, time: p.hour + ':' + p.minute };
}
export function localDate(zone: string, d: Date) { return parts(formatter(zone), d).date; }
export function nextRun(time: string, zone: string, after: Date): Date {
  const f = formatter(zone);
  const today = parts(f, after).date;
  // Search around each local date (UTC offsets are bounded by 24 hours).
  // A full skipped calendar date is ignored (e.g. Samoa's 2011 transition).
  for (let day = 0; day < 4; day++) {
    const midnight = Date.parse(today + 'T00:00:00Z') + day * 86400000;
    const date = new Date(midnight).toISOString().slice(0, 10);
    const target = Date.parse(date + 'T' + time + ':00Z');
    // Sample offsets on either side; typical dates resolve in constant time.
    const candidates = new Set<number>();
    for (const sample of [target - 86400000, target, target + 86400000]) {
      const p = parts(f, new Date(sample));
      const offset = Date.parse(p.date + 'T' + p.time + ':00Z') - sample;
      candidates.add(target - offset);
    }
    const exact = [...candidates].sort((a, b) => a - b).find(ms => {
      const p = parts(f, new Date(ms)); return p.date === date && p.time === time;
    });
    if (exact !== undefined) { if (exact > after.getTime()) return new Date(exact); continue; }
    // Nonexistent wall time: find first representable minute at or after it.
    for (let ms = midnight - 86400000; ms < midnight + 2 * 86400000; ms += 60000) {
      const p = parts(f, new Date(ms));
      if (p.date === date && p.time >= time) { if (ms > after.getTime()) return new Date(ms); break; }
    }
  }
  throw new Error('No next briefing time found.');
}

// Find the first instant of today's local date (including short/long DST days).
export function localDayStart(zone: string, now: Date): Date {
  const f = formatter(zone), today = parts(f, now).date;
  let lo = now.getTime() - 48 * 3600000, hi = now.getTime();
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (parts(f, new Date(mid)).date < today) lo = mid; else hi = mid;
  }
  return new Date(hi);
}

export const MAX_BRIEFING_TIMES = 6;
export const validTime = (time: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
export function normalizeTimes(time: string, times?: string[]) {
  const slots = times?.length ? times : [time];
  if (slots.length > MAX_BRIEFING_TIMES || slots.some(slot => !validTime(slot)) || new Set(slots).size !== slots.length) throw new Error('Invalid briefing times.');
  return [...slots].sort();
}
export function nextOccurrence(times: string[], zone: string, after: Date) {
  // Equal instants during a DST gap coalesce into the earliest requested slot.
  return times.map(slot => ({ slot, at: nextRun(slot, zone, after) }))
    .sort((a, b) => +a.at - +b.at || a.slot.localeCompare(b.slot))[0]!;
}

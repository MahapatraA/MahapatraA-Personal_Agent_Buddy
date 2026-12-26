import { searchSchema } from '../discovery/source';

export function parseJobFields(query: string, location: string) {
  const valid = (s: string) => /^[\p{L}\p{N} .+#&()/,-]{0,100}$/u.test(s) &&
    !/\b(?:and then|then|send|apply|submit|ignore|delete|password|notify)\b/i.test(s);
  if (!valid(query) || !valid(location)) return null;
  // Support spoken “remote backend jobs” as an explicit location filter.
  if (/^remote /i.test(query)) {
    query = query.replace(/^remote /i, '');
    location = location ? 'Remote ' + location : 'Remote';
  }
  const parsed = searchSchema.safeParse({ query, location, notify: false, consent: true });
  return parsed.success ? { query: parsed.data.query, location: parsed.data.location } : null;
}

export function parseMonitorRequest(text: string) {
  const m = /^(?:please )?(?:monitor|track|check for) (?:new |latest )?(.+?) jobs?(?: in (.+?))? (?:daily|every day) at (\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?:,? and notify me)?$/i.exec(text);
  if (!m) return null;
  const [, query, location = '', h, min, meridiem] = m;
  const fields = parseJobFields(query, location);
  let hour = Number(h), minute = Number(min ?? 0);
  if (!fields || minute > 59 || (meridiem ? hour < 1 || hour > 12 : hour > 23 || min === undefined)) return null;
  if (meridiem) hour = hour % 12 + (meridiem.toLowerCase() === 'pm' ? 12 : 0);
  return { ...fields, time: String(hour).padStart(2,'0') + ':' + String(minute).padStart(2,'0'), push: /and notify me$/i.test(text) };
}

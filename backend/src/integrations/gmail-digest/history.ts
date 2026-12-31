import { localDate } from '../../briefings/schedule';

export const MAX_HISTORY_DAYS = 36525; // bounded to a century; actual start cannot precede the Unix epoch
export type GmailHistory = { days: number } | { start: string; end?: string } | { period: 'lastMonth' | 'lastWeek' | 'lastYear' } | { weekday: number };
const isoDate = (date: string) => date >= '1970-01-01' && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
  Number.isFinite(Date.parse(date + 'T00:00:00Z')) && new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) === date;
const dayMs = 86400000;
export function parseHistorySuffix(raw: string): { rest: string; history: GmailHistory } | null {
  // Normalize only explicitly year-qualified named dates; preserve the
  // surrounding range operators and reject ambiguous numeric/omitted years.
  const months=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
  const names='(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec)';
  const date=(year:string,month:string,day:string)=>year+'-'+String(months.indexOf(month.slice(0,3).toLowerCase())+1).padStart(2,'0')+'-'+day.padStart(2,'0');
  const rangeStart=raw.search(/ (?:from|between|on|since) (?=\d|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i);
  const prefix=rangeStart>=0?raw.slice(0,rangeStart):'';
  const normalized=prefix+(rangeStart>=0?raw.slice(rangeStart):raw).replace(new RegExp('\\b(\\d{1,2})(?:st|nd|rd|th)? ('+names+') (\\d{4})\\b','gi'),(_m,d,m,y)=>date(y,m,d))
    .replace(new RegExp('\\b('+names+') (\\d{1,2})(?:st|nd|rd|th)?,? (\\d{4})\\b','gi'),(_m,m,d,y)=>date(y,m,d));
  const range = / (?:from (\d{4}-\d{2}-\d{2}) (?:to|through) (\d{4}-\d{2}-\d{2})|between (\d{4}-\d{2}-\d{2}) and (\d{4}-\d{2}-\d{2})|on (\d{4}-\d{2}-\d{2})|since (\d{4}-\d{2}-\d{2}))$/i.exec(normalized);
  if (range) {
    const start = range[1] ?? range[3] ?? range[5] ?? range[6];
    const end = range[2] ?? range[4] ?? range[5];
    if (!isoDate(start) || (end && (!isoDate(end) || end < start))) return null;
    return { rest: normalized.slice(0, range.index), history: { start, ...(end ? { end } : {}) } };
  }
  const prior = / (?:(?:from|in|over) )?(?:the )?last (week|year|sunday|monday|tuesday|wednesday|thursday|friday|saturday)$/i.exec(raw);
  if(prior) {
    const name=prior[1].toLowerCase();
    const weekday=['sunday','monday','tuesday','wednesday','thursday','friday','saturday'].indexOf(name);
    return {rest:raw.slice(0,prior.index),history:weekday>=0?{weekday}:{period:name==='week'?'lastWeek':'lastYear'}};
  }
  const month = / (?:(?:from|in|over) )?(?:the )?last month$/i.exec(raw);
  if(month)return {rest:raw.slice(0,month.index),history:{period:'lastMonth'}};
  const rolling = / (?:(?:from|in|over) )?(?:the )?(?:last|past) (\d{1,5}|one|two|three|four|five|six|seven|eight|nine|ten|fourteen|thirty) (days?|weeks?)$/i.exec(raw);
  const words:Record<string,number>={one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10,fourteen:14,thirty:30};
  const days=rolling?(words[rolling[1].toLowerCase()]??Number(rolling[1]))*(/^week/i.test(rolling[2])?7:1):0;
  return rolling && days >= 1 && days <= MAX_HISTORY_DAYS && !(days===7&&/^days?$/i.test(rolling[2]))
    ? { rest: raw.slice(0, rolling.index), history: { days } } : null;
}

// First instant at or after the requested local date, even across a DST gap.
export function historyBoundary(day: string, zone: string) {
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
  if ('period' in history || 'weekday' in history) {
    const today=new Date(localDate(zone,now)+'T00:00:00Z');
    let start:Date, end:Date, label:string;
    if ('weekday' in history) {
      if(!Number.isInteger(history.weekday)||history.weekday<0||history.weekday>6)return null;
      const offset=(today.getUTCDay()-history.weekday+7)%7||7;
      start=new Date(+today-offset*dayMs);end=new Date(+start+dayMs);label='last '+['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][history.weekday];
    } else if(history.period==='lastWeek') {
      end=new Date(+today-((today.getUTCDay()+6)%7)*dayMs);start=new Date(+end-7*dayMs);label='last calendar week';
    } else if(history.period==='lastYear') {
      end=new Date(Date.UTC(today.getUTCFullYear(),0,1));start=new Date(Date.UTC(today.getUTCFullYear()-1,0,1));label='last calendar year';
    } else {
      end=new Date(Date.UTC(today.getUTCFullYear(),today.getUTCMonth(),1));
      start=new Date(end);start.setUTCMonth(start.getUTCMonth()-1);label='last calendar month';
    }
    if(+start<0)return null;
    return {from:historyBoundary(start.toISOString().slice(0,10),zone),to:historyBoundary(end.toISOString().slice(0,10),zone),label:label+' ('+zone+')'};
  }
  if ('days' in history) {
    if (!Number.isInteger(history.days) || history.days < 1 || history.days > MAX_HISTORY_DAYS || +now - history.days * dayMs < 0) return null;
    return { from: new Date(+now - history.days * dayMs), to: now, label: 'last ' + history.days + ' days' };
  }
  if (!isoDate(history.start) || (history.end && !isoDate(history.end))) return null;
  const last = history.end ?? localDate(zone, now);
  if (last < history.start || last > localDate(zone, now)) return null;
  const from = historyBoundary(history.start, zone);
  const end = new Date(Date.parse(last) + dayMs).toISOString().slice(0, 10);
  const to = new Date(Math.min(+now, +historyBoundary(end, zone)));
  if (+from >= +to || localDate(zone, from) !== history.start) return null;
  return { from, to, label: (history.end ? history.start + ' through ' + last : 'since ' + history.start) + ' (' + zone + ')' };
}

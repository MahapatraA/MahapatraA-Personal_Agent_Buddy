import { parseHistorySuffix } from '../integrations/gmail-digest/history';
import { filteredGmailIntent } from '../integrations/gmail-digest/intent';
import type { LocalCommand } from './commands';
import { parseJobFields } from '../monitoring/command';

/** Normalize spoken punctuation, spaces and the polite command envelope.
 * Run only on a fresh, bounded single-line user message. */
export function commandText(message: string): string {
  let text = message.trim().replace(/[’]/g, "'").replace(/ +/g, ' ');
  text = text.replace(/^(?:hey[ ,]+)?buddy[,: ]+/i, '')
    .replace(/^(?:(?:can|could|would|will) you(?: please)?|please) +/i, '')
    .replace(/[?!.,]+$/, '').trim()
    .replace(/(?:,? please|,? thanks|,? thank you)$/i, '').trim();
  return text;
}

const counts: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, 'twenty one': 21, 'twenty two': 22, 'twenty three': 23,
  'twenty four': 24, 'twenty five': 25
};
const count = (text: string): number | undefined => {
  if (/^\d{1,3}$/.test(text)) return Number(text);
  const key = text.toLowerCase().replace(/-/g, ' ');
  return Object.hasOwn(counts, key) ? counts[key] : undefined;
};

// A closed vocabulary of modifiers. Unknown filters (sender, mailbox other than
// inbox, dates, "important" etc.) must not be silently dropped.
function gmail(text: string): LocalCommand | null {
  // Keep the existing bare account-status command non-reading, including
  // when reconstructing a completed status turn from older chat history.
  if (/^(?:check|show|read) (?:my )?gmail$/i.test(text)) return null;
  if (/^(?:my )?(?:gmail|email|inbox) (?:summary|digest|recap)$/i.test(text)) return { kind: 'gmail', scope: 'recent' };
  if (/^(?:summari[sz]e|summeri[sz]e|sum up|recap) (?:the )?(?:last|past) 24 hours of (?:my )?(?:gmail|emails?|mail|inbox)$/i.test(text)) return { kind: 'gmail', scope: 'recent' };
  const request = /^(?:summari[sz]e|summeri[sz]e|sum up|recap|summary of|give me (?:a |the )?(?:quick )?(?:summary|overview|digest|rundown) of|brief me (?:on|about)|catch me up (?:on|with)|read(?: me)?|check|show(?: me)?|tell me (?:about|what(?:'s| is) new in)) +(.+)$/i.exec(text);
  if (!request) return null;
  const body = request[1].toLowerCase();
  const match = /^(.*?)\b(?:gmail(?: messages| emails)?|gmails|emails?|mails?|inbox(?: messages)?)(?: (.*))?$/.exec(body);
  if (!match) return null;
  let before = match[1].trim();
  const after = match[2] ?? '';
  let limit: number | undefined;
  const numbered = /\b(?:last|latest|recent|most recent) +([\w -]+)$/.exec(before);
  if (numbered && count(numbered[1]) !== undefined) {
    limit = count(numbered[1]);
    if (!limit || limit > 25) return null;
    before = before.slice(0, numbered.index).trim();
  }
  if (!/^(?:(?:all|my|the|today'?s|today|recent|latest|new|unread|most recent)(?: |$))*$/.test(before)) return null;
  if (!/^(?:|today|from today|since midnight|(?:i (?:got|received)|that (?:came in|i received)) today|from (?:the )?(?:last|past) 24 hours|(?:in|over) the (?:last|past) 24 hours)$/.test(after)) return null;
  const today = /\b(?:today|since midnight)\b/.test(before + ' ' + after);
  const unread = /\bunread\b/.test(before);
  // A count plus an explicit 24-hour/unread filter requires a narrower query
  // than the existing all-date count adapter supports. Ask instead of widening.
  if (limit && !today && /24 hours/.test(after)) return {...{kind:'gmail' as const,scope:unread?'unread' as const:'recent' as const,limit,withinRecent:true}};
  const allHistory = /\ball\b/.test(before) && !today && !after && !limit && !/\b(?:recent|latest|new|most recent)\b/.test(before);
  return { kind: 'gmail', scope: today ? unread ? 'unreadToday' : 'today' : unread ? 'unread' : 'recent', ...(limit ? { limit } : {}), ...(allHistory ? { allHistory: true } : {}) };
}

export function naturalReadIntent(text: string): LocalCommand | null {
  const filtered = filteredGmailIntent(text);
  if (filtered) return filtered;
  // A narrow local career digest answers common recruiter/interview questions
  // without claiming sender verification or exposing unrelated highlights.
  const career = /^(?:(?:any|are there any|have I got any|do I have any) (?:recruiter|recruitment|interview|hiring|job) emails?|did any recruiters? email me|have any recruiters? emailed me)(?: (today|in the last 24 hours))?$/i.exec(text);
  if (career) return { kind: 'gmail', scope: career[1]?.toLowerCase() === 'today' ? 'today' : 'recent', focus: 'career' };
  const important = /^(?:anything important|any important emails?|is there anything important) in my (?:inbox|gmail|mailbox)(?: (today))?$/i.exec(text);
  if (important) return { kind: 'gmail', scope: important[1] ? 'today' : 'recent' };
  const mail = gmail(text);
  if (mail) return mail;
  const inboxQuestion = /^(?:tell me )?(?:what(?:'s| is) new (?:in|with) my (?:gmail|inbox|emails?)|(?:what|which) (?:new )?(?:emails?|mails?) (?:have I (?:got|received)|did I (?:get|receive)|I (?:got|received)))(?: (today|in the last 24 hours))?$/i.exec(text);
  if (inboxQuestion) return { kind: 'gmail', scope: inboxQuestion[1]?.toLowerCase() === 'today' ? 'today' : 'recent' };
  const historic=parseHistorySuffix(text);
  const calendarRead=/^(?:show(?: me)?|list|check|read(?: me)?) (?:my )?(?:calendar(?: events)?|schedule|agenda|meetings|appointments|events)$/i;
  const past=/(?: (?:for )?yesterday| (?:in |over )?(?:the )?last (?:7|seven) days)$/i.exec(text);
  if(past&&calendarRead.test(text.slice(0,past.index)))return /yesterday/i.test(past[0])?{kind:'calendar',window:'yesterday'}:{kind:'calendar',calendarHistory:{days:7}};
  if(historic&&calendarRead.test(historic.rest))
    return {kind:'calendar',calendarHistory:historic.history};
  const calendar = /^(?:(?:what(?:'s| is) (?:on|in) my (?:calendar|schedule|agenda)|what (?:meetings|appointments|events) (?:do I have|are scheduled)|(?:do I have|have I got) any (?:meetings|appointments|events)|(?:check|show(?: me)?|list|read(?: me)?) (?:my )?(?:calendar(?: events)?|schedule|agenda|meetings|appointments|events))(?: (?:for )?(today|tomorrow|this week))?|(?:what(?:'s| is) my (?:calendar|schedule|agenda)(?: like)?) (today|tomorrow))$/i.exec(text);
  if (calendar) {
    const day = (calendar[1] ?? calendar[2])?.toLowerCase();
    // "this week" is not necessarily the next seven days.
    if (day === 'this week') return null;
    return { kind: 'calendar', ...(day ? { window: day as 'today' | 'tomorrow' } : {}) };
  }
  if (/^(?:give me|show me|read me|play|tell me|catch me up on) (?:my |the )?(?:latest |daily )?briefing$/i.test(text)) return { kind: 'briefing' };

  // The search verb, role and optional location must all be supplied by the
  // user. This is discovery only, not monitoring, application or submission.
  const job = /^(?:find|search(?: for)?|look for|show(?: me)?|give me|list|help me find|I(?:'m| am) looking for|are there (?:any|new)) (?:me )?(?:(newly listed|new listed|new|latest|recent) )?(?:(?:jobs?|openings?|vacancies|positions|roles) (?:for|of) (.+?)|(.+?) (?:jobs?|openings?|vacancies|positions|roles))(?: in (.+))?$/i.exec(text);
  if (job) {
    const role = job[2] ?? job[3];
    const location = job[4] ?? '';
    if (/\b(?:today|yesterday|posted|last \d|this week|every day|daily|online|on the web|on linkedin|on indeed)\b/i.test(role + ' ' + location)) return null;
    const fields = parseJobFields(role, location);
    if (fields) return { kind: 'jobs', ...fields, ...(job[1] ? { newOnly: true } : {}) };
  }
  return null;
}

export function unsupportedReadIntent(text: string): string | null {
  const verb = /^(?:summari[sz]e|summeri[sz]e|sum up|recap|give me|brief me|catch me up|read|show|check|list|tell me|what|which|do I have|have I got|find|search|look for|help me find|I(?:'m| am) looking for)\b/i;
  if (!verb.test(text)) return null;
  // Keep general educational questions in chat; mark private/specific tool
  // requests as clarifications so they are not fed into the ordinary LLM.
  if (/^(?:who|which recruiters?) (?:emailed|mailed) me\b/i.test(text)||/\b(?:emails?|gmail|inbox) (?:from|between|since|with subject)\b/i.test(text)||/\b(?:my|the|today'?s|unread|recent|latest|all)\b.*\b(?:gmail|gmails|emails?|inbox|mails?)\b|\b(?:summari[sz]e|summeri[sz]e|sum up|recap|catch me up on)\s+(?:gmail|gmails|emails?|inbox)\b/i.test(text))
    return 'Which inbox messages should I summarize? Try today, yesterday, a date range (YYYY-MM-DD to YYYY-MM-DD), the last N days (since 1970), unread, all inbox dates, the latest 1–25 emails, a sender’s full email address, a subject phrase, or emails needing a reply. I haven’t accessed your email.';
  if (/\bmy\s+(?:calendar|schedule|agenda|meetings|appointments|events)\b|\b(?:calendar|schedule|agenda|meetings|appointments|events)\b.*\bthis week$/i.test(text))
    return 'Which calendar window would you like: today, tomorrow or the next seven days? No events were read.';
  if (/^(?:find|search|look for|show|give me|list|help me find|I(?:'m| am) looking for)\b.*\b(?:jobs?|openings?|vacancies|positions|roles)\b/i.test(text))
    return 'Tell me the role and optional location. I can search configured career boards for matches, but cannot verify posting dates. No search was run.';
  return null;
}

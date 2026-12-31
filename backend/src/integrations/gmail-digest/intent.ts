import { parseHistorySuffix } from './history';
import type { LocalCommand } from '../../agents/commands';
import { exactSender, subjectPhrase, type GmailFocus, type GmailFilters, type GmailPeriod } from './filters';

type GmailCommand = Extract<LocalCommand, { kind: 'gmail' }>;
const focusNames: Record<string, GmailFocus> = {
  career: 'career', 'career-related': 'career', job: 'career', recruiter: 'career', recruitment: 'career', hiring: 'career',
  interview: 'interview', 'interview-related': 'interview', assessment: 'assessment', 'online assessment': 'assessment', oa: 'assessment',
  'job offer': 'offer', 'offer letter': 'offer', actionable: 'action', 'action required': 'action',
  important: 'important', urgent: 'important', finance: 'finance', financial: 'finance', payment: 'finance', deadline: 'deadline', reply: 'reply'
};
const focusOf = (text: string): GmailFocus | undefined => Object.hasOwn(focusNames, text) ? focusNames[text] : undefined;
const scopeOf = (today: boolean, unread: boolean): NonNullable<GmailCommand['scope']> => today ? unread ? 'unreadToday' : 'today' : unread ? 'unread' : 'recent';
function dateSuffix(raw: string) {
  const m = /(?:^| )(?:(?:from|in|over) (?:the )?)?(today|yesterday|(?:the )?(?:last|past) (?:24 hours|(?:7|seven) days))$/i.exec(raw);
  return m ? { rest: raw.slice(0, m.index).trim(), date: m[1].toLowerCase() } : { rest: raw, date: '' };
}
const periodOf = (date: string): GmailPeriod | undefined => date === 'yesterday' ? 'yesterday' : /days$/.test(date) ? 'week' : undefined;
const command = (focus: GmailFocus | undefined, date: string, unread = false, filters?: GmailFilters): GmailCommand => {
  const period = periodOf(date);
  return { kind: 'gmail', scope: scopeOf(date === 'today', unread), ...(period ? { period } : {}),
    ...(focus ? { focus } : {}), ...(filters && Object.keys(filters).length ? { filters } : {}) };
};

/** This parser consumes the entire explicit read request. It never derives a
 * filter from the model, mailbox content, a display name or an arbitrary query. */
export function filteredGmailIntent(text: string): GmailCommand | null {
  if (text.length > 350 || /[\p{Cc}\p{Cf}]/u.test(text)) return null;
  const historical = parseHistorySuffix(text);
  const split = historical ? { rest: historical.rest, date: '' } : dateSuffix(text);
  const raw = split.rest, date = split.date;
  const scoped = (...args: Parameters<typeof command>): GmailCommand => ({
    ...command(...args), ...(historical ? { history: historical.history } : {})
  });
  const who=/^who (?:emailed|mailed) me$/i.exec(raw);
  if(who)return {...scoped(undefined,date),includeSender:true};
  if(/^which recruiters? emailed me$/i.test(raw))return {...scoped('career',date),includeSender:true};
  const direct = /^(?:(?:which|what) (?:of my |my )?(?:unread )?(?:emails?|messages?) (?:need|require) (?:a )?(reply|response|action|confirmation)|(?:do I have any|any|show me|list) (?:unread )?(?:emails?|messages?) (?:that |which )?(?:need|require|requiring) (?:a )?(reply|response|action|confirmation)|(?:what|which|any|are there any|show me) (?:email |inbox )?deadlines? (?:in|from) my (?:emails?|inbox|gmail))$/i.exec(raw);
  if (direct) {
    const key = (direct[1] ?? direct[2] ?? 'deadline').toLowerCase();
    return scoped(key === 'deadline' ? 'deadline' : key === 'action' ? 'action' : 'reply', date, /\bunread\b/i.test(raw));
  }
  if (/^(?:anything important|any important emails?|is there anything important) in my (?:inbox|gmail|mailbox)$/i.test(raw))
    return scoped('important', date);
  const question = /^(?:any|are there any|have I got any|do I have any) (?:unread )?(.+?) emails?$/i.exec(raw);
  if (question) {
    const focus = focusOf(question[1].toLowerCase());
    return focus ? scoped(focus, date, /\bunread\b/i.test(raw)) : null;
  }
  const request = /^(?:summari[sz]e|summeri[sz]e|sum up|recap|give me (?:a |the )?(?:quick )?(?:summary|overview|digest|rundown) of|brief me (?:on|about)|catch me up (?:on|with)|read(?: me)?|check|show(?: me)?|find|search(?: for)?|list) +(.+)$/i.exec(raw);
  if (!request) return null;
  const mail = /^(.*?)\b(?:gmail messages|gmail emails|gmails|gmail|emails?|mails?|inbox(?: messages)?)(?: (.*))?$/i.exec(request[1]);
  if (!mail) return null;
  let before = mail[1].trim().toLowerCase();
  const counted=/^(?:my )?(?:the )?(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten) /.exec(before);
  const words:Record<string,number>={one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10};
  const limit=counted?(words[counted[1]]??Number(counted[1])):undefined;
  if(limit!==undefined&&(limit<1||limit>25))return null;
  if(counted)before=before.slice(counted[0].length);
  let after = mail[2] ?? '';
  const filters: GmailFilters = {};
  const sender = /^from (\S+)(?: (.*))?$/i.exec(after);
  if (sender) {
    if (!exactSender(sender[1])) return null;
    filters.sender = sender[1].toLowerCase();
    after = sender[2] ?? '';
  }
  const subject = /^(?:with (?:the )?subject|subject containing|subject) (?:"([^"]+)"|([\p{L}\p{N} _-]+))$/iu.exec(after);
  if (subject) {
    const phrase = subject[1] ?? subject[2];
    if (!subjectPhrase(phrase)) return null;
    filters.subject = phrase;
    after = '';
  }
  // A typed filter can also be a closed action/deadline question.
  let focus: GmailFocus | undefined;
  if (/^(?:that |which )?(?:need|require|requiring) (?:a )?(?:reply|response|confirmation)$/i.test(after)) { focus = 'reply'; after = ''; }
  else if (/^(?:that |which )?(?:need|require|requiring) action$/i.test(after)) { focus = 'action'; after = ''; }
  else if (/^(?:with|mentioning) (?:a )?deadlines?$/i.test(after)) { focus = 'deadline'; after = ''; }
  if (after) return null;
  const unread = /\bunread\b/.test(before);
  const today = /\btoday'?s?\b/.test(before);
  const allHistory = /\ball\b/.test(before) && !today && !date && !historical && !/\b(?:recent|latest|new)\b/.test(before);
  before = before.replace(/\b(?:my|the|all|unread|recent|latest|new|today'?s?)\b/g, '').replace(/ +/g, ' ').trim();
  if (before) {
    const value = focusOf(before);
    if (!value || focus) return null;
    focus = value;
  }
  if (today && (historical || (date && date !== 'today'))) return null;
  if (!focus && !Object.keys(filters).length && !periodOf(date) && !historical && !limit) return null; // legacy plain digest
  return { ...scoped(focus, today ? 'today' : date, unread, filters), ...(limit?{limit}:{}), ...(limit&&/24 hours/.test(date)?{withinRecent:true}:{}), ...(allHistory ? { allHistory: true } : {}) };
}

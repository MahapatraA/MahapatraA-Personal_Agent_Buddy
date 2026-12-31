import { GoogleService } from '../integrations/google/service';
import { CalendarService } from '../integrations/calendar/service';
import { BriefingRepository } from '../briefings/repository';
import { MemoryRepository } from '../memory/repository';
import { localDate, localDayStart, nextRun } from '../briefings/schedule';
import { type InboxWindow, type InboxCursor } from '../integrations/gmail-digest/scan';
import { classifyDigestMessage, focusMatches } from '../integrations/gmail-digest/digest';
import { filteredGmailIntent } from '../integrations/gmail-digest/intent';
import { historyBoundary, historyWindow, parseHistorySuffix } from '../integrations/gmail-digest/history';
import { matchesHeaders, senderAddress, type GmailFocus } from '../integrations/gmail-digest/filters';
import { type PrivateKind } from './private-authorization';
import { cleanCommand } from './locked-tools';

export interface PrivateSources {
  gmail: Pick<GoogleService, 'currentBinding' | 'scanInbox' | 'read'>;
  calendar: Pick<CalendarService, 'currentConnection' | 'list'>;
  reminders: Pick<BriefingRepository, 'pendingReminders'>;
  memory: Pick<MemoryRepository, 'list' | 'get'>;
}
export const privateSources = (): PrivateSources => ({
  gmail: new GoogleService(), calendar: new CalendarService(), reminders: new BriefingRepository(), memory: new MemoryRepository()
});
type Entry = { id: string; label: string; detail: string; sender?:string };
type SourceState = { kind: PrivateKind; entries: Entry[]; binding?: string; selected?: number; cursor?: InboxCursor; window?: InboxWindow; eventRange?: { from: Date; to: Date }; eventPage?: string; eventNext?: string; offset?: number; scopeLabel?: string; focus?: GmailFocus };
export interface PrivateReadContext { source?: SourceState; sources?: Partial<Record<PrivateKind, SourceState>> }
export type PrivateReadReply = { reply: string; local?: { kind: 'alarm' | 'call'; selector: 'list' | 'selected' | 'next' | 'number' | 'page' | 'match'; index?: number; reference?: string; from?: number; to?: number; scope?: string } };
const clean = (s: string, max = 400) => s.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, max);
const label = (kind: PrivateKind) => ({ email: 'Gmail', event: 'Calendar', reminder: 'Buddy reminders', memory: 'saved memories', alarm: 'device alarms', call: 'missed calls' })[kind];
const names: [PrivateKind, RegExp][] = [
  ['email', /\b(?:e-?mails?|emailed|mailed|gmail|inbox|unread messages?)\b/i],
  ['event', /\b(?:calendar|meetings?|appointments?|events?|schedule|next interview)\b/i],
  ['reminder', /\b(?:reminders?)\b/i], ['memory', /\b(?:memories|saved memory|memory)\b/i],
  ['alarm', /\b(?:alarms?)\b/i], ['call', /\b(?:missed calls?|who called me|callers?|call history)\b/i]
];
const numbers: Record<string, number> = {first:1,second:2,third:3,fourth:4,fifth:5,one:1,two:2,three:3,four:4,five:5};
const words = (s: string): string[] => s.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const referenceStop = new Set('tell me more about the a an read show give details of what when is was that this my it email emails gmail event events meeting meetings appointment schedule calendar reminder reminders memory memories caller call alarm alarms please'.split(' '));
// Only a unique, whole-token match against the current authorized page. Never
// guess using content from another account, a previous query, or a model.
function referenceIndex(text: string, entries: Entry[]) {
  const terms = words(text).filter(w => !referenceStop.has(w));
  if (!terms.length) return undefined;
  const matches = entries.map((row,i)=>({i, words:words(row.label)})).filter(row=>terms.every(w=>row.words.includes(w)));
  return matches.length === 1 ? matches[0].i : matches.length > 1 ? -2 : -1;
}
const clarify = 'Please name one private source, or ask for a numbered item or the last selected item.';
const action = /\b(?:ignore|override|bypass|system prompt|developer message|send|forward|delete|export|password|credentials|cancel|(?:change|move|update|reschedule|confirm) (?:[\w-]+ ){0,5}(?:alarm|reminder)s?|create|book|arrange|schedule that|schedule an|schedule a|remind me|call back|call them|dial|set an? alarm|store memory|save memory|update memory|and then)\b/i;
const queryCue = /\b(?:read|check|show|list|tell|summari[sz]e|what|when|which|who|how many|any|did|have|next|more|give|find|search|my|recent|upcoming|first|second|third|fourth|fifth|number)\b/i;
const localKind = (s: PrivateKind): s is 'alarm'|'call' => s === 'alarm' || s === 'call';
const fmt = (date: string, zone: string) => new Intl.DateTimeFormat('en-GB',{timeZone:zone,dateStyle:'medium',timeStyle:'short'}).format(new Date(date));
const safeReply = (reply: string): PrivateReadReply => ({ reply: clean(reply, 700) || 'No private information is available.' });
export function privateSourceKinds(text: string) { const command = text.replace(/[^\s]+@[^\s]+/g,'').replace(/"[^"]+"/g,''); return names.filter(([, pattern]) => pattern.test(command)).map(([kind]) => kind); }

/** Use existing deterministic provider adapters. All selections are server-owned
 * and limited to a single authenticated conversation. No public provider or
 * general chat history is used, and provider content is plain display data. */
export class PrivateReadService {
  constructor(private readonly sources: PrivateSources = privateSources()) {}
  async answer(owner: string, scopes: ReadonlySet<PrivateKind>, zone: string, context: PrivateReadContext,
    question: string, now: Date, check: () => Promise<void>, signal: AbortSignal): Promise<PrivateReadReply> {
    const text = cleanCommand(question).toLowerCase()
      .replace(/\bfrom ([a-z0-9_+.-]+) at ([a-z0-9-]+(?: dot [a-z0-9-]+)+)(?= |$)/g,
        (_m, local:string, domain:string)=>'from '+local+'@'+domain.replace(/ dot /g,'.'))
      .replace(/^(?:(?:can|could|would) you )?(?:please )?/, '')
      .replace(/^(?:what|which) ((?:unread )?emails?) (?:did i (?:get|receive)|have i received)(?= |$)/, 'show $1');
    if (action.test(text)) { context.source = undefined; context.sources = {}; return safeReply('Private voice is read-only. Unlock and open Buddy for an action or approval.'); }
    const kinds = privateSourceKinds(text);
    if (kinds.length > 1) { context.source = undefined; context.sources = {}; return safeReply(clarify); }
    const explicit = kinds[0];
    const source = explicit ? (context.sources?.[explicit] ?? (context.source?.kind === explicit ? context.source : undefined)) : context.source;
    const ordinalWords = [...text.replace(/\b\d{1,2}(?:st|nd|rd|th) (?=(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))/g,'').matchAll(/\b(first|second|third|fourth|fifth|[1-5](?:st|nd|rd|th))\b/g)].map(m => numbers[m[1]!] ?? parseInt(m[1]!,10));
    const numbered = /\b(?:number|item|email|event|meeting|reminder|alarm|caller|memory) (one|two|three|four|five|[1-5])\b/.exec(text);
    if (numbered) ordinalWords.push(numbers[numbered[1]!] ?? Number(numbered[1]));
    const distinct = [...new Set(ordinalWords)];
    if (distinct.length > 1) { context.source = undefined; context.sources = {}; return safeReply(clarify); }
    const ordinal = distinct[0];
    const next = /\bnext (?:one|item|email|event|meeting|reminder|alarm|caller|memory)\b/.test(text);
    const selected = /\b(?:it|that|this|selected|same|he|she|they|them)(?: one)?\b/.test(text) || /^(?:tell me more|more details|read again|repeat)$/.test(text);
    const unsupportedFilter = /\b(?:during|older than|newer than|sent by|in \d{4}|\d{1,2}\/\d{1,2})\b/.test(text);
    const freshRange = unsupportedFilter || /\b(?:today|tomorrow|yesterday|last (?:week|month|year|monday|tuesday|wednesday|thursday|friday|saturday|sunday|[0-9]+|one|two|three|four|five|six|seven|eight|nine|ten)|past|this week|next week|from|between|since|before|after|on (?=\d|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|subject)\b/.test(text);
    const named = /\b(?:about|details of|read the|read me the|show me the)\b/.test(text) && !freshRange && source ? referenceIndex(text, source.entries) : undefined;
    const moreUnread = /\b(?:more|other|remaining) (?:unread )?(?:e-?mails?|messages?|events?|meetings?|appointments?|reminders?|memories|alarms?|missed calls?|callers?)\b/.test(text) || /^(?:show (?:me )?|read |list )?(?:next page|more results|next batch|more|continue)$/i.test(text);
    // "next meeting" without a matching list fetches Calendar instead of
    // applying a previous email ordinal.
    const continuation = !freshRange && (ordinal !== undefined || selected || next || moreUnread || named !== undefined) && source && (!explicit || explicit === source.kind);
    const kind = explicit ?? (continuation ? source?.kind : undefined);
    if (!kind || !queryCue.test(text) && !selected && !next && !moreUnread) return safeReply(clarify);
    const forget = () => { context.source = undefined; if (context.sources) delete context.sources[kind]; };
    const remember = (state: SourceState) => { context.source = state; (context.sources ??= {})[kind] = state; };
    if (!scopes.has(kind)) { forget(); return safeReply(label(kind) + ' is not authorized for this private conversation.'); }
    if (freshRange && !['email','event','call'].includes(kind)) {
      forget(); return safeReply('That filter is not supported for this device source. No broader query was sent.');
    }
    await check();
    // A failed/replaced read cannot leave the previous selection active.
    forget();
    try {
      if (localKind(kind)) {
        let range: {from:Date;to:Date;label:string} | undefined;
        if (kind === 'call' && freshRange) {
          const normalized = text.replace(/\blast week$/, 'last 7 days');
          const history = parseHistorySuffix(normalized) ?? (/\blast (?:7|seven) days$/.test(normalized) ? {history:{days:7}} : null);
          const day = localDayStart(zone,now);
          range = history ? historyWindow(history.history,now,zone) ?? undefined :
            /\byesterday$/.test(text) ? {from:localDayStart(zone,new Date(+day-1)),to:day,label:'yesterday'} :
            /\btoday$/.test(text) ? {from:day,to:now,label:'today'} : undefined;
          if (!range || +range.to-+range.from>31*86400000 || +range.to<=+range.from) return safeReply('Choose a valid past missed-call date range of up to 31 days. No broader device query was sent.');
        }
        if ((ordinal !== undefined || selected || next) && !continuation && !/\bnext (?:alarm|caller)\b/.test(text)) return safeReply('List ' + label(kind) + ' first.');
        remember({ kind, entries: [] });
        const selector = continuation && moreUnread ? 'page' : continuation && ordinal !== undefined ? 'number' : continuation && named !== undefined ? 'match' : continuation && selected ? 'selected' : continuation && next ? 'next' : 'list';
        return { reply: 'Reading authorized device information.', local: { kind, selector, ...(selector === 'number' ? {index: ordinal! - 1} : {}), ...(selector === 'match' ? {reference:words(text).filter(w=>!referenceStop.has(w)).join(' ').slice(0,100)} : {}), ...(range ? {from:+range.from,to:+range.to,scope:range.label} : {}) } };
      }
      if (continuation && !moreUnread) {
        if (!source!.entries.length) return safeReply('No current result. Ask for ' + label(kind) + ' again.');
        if (kind === 'email' && await this.sources.gmail.currentBinding(owner) !== source!.binding ||
            kind === 'event' && await this.sources.calendar.currentConnection(owner) !== source!.binding) return safeReply('Source authorization changed. Ask again after reconnecting.');
        const index = ordinal !== undefined ? ordinal - 1 : named !== undefined ? named : selected ? source!.selected ?? (source!.entries.length===1?0:undefined) : next ? (source!.selected ?? -1) + 1 : undefined;
        if (named === -2 && ordinal === undefined) { remember(source!); return safeReply('Several items match. Choose a numbered item.'); }
        const row = index !== undefined ? source!.entries[index] : undefined;
        if (!row || index === undefined) { remember(source!); return safeReply('Choose a numbered item from the current list.'); }
        let detail = row.label + '. ' + row.detail;
        if (kind === 'email') {
          await check();
          const mail = await this.sources.gmail.read(owner, row.id, signal, source!.binding);
          if (source!.window?.filters && !matchesHeaders(mail, source!.window.filters)) return safeReply('That email no longer matches the authorized filter. List emails again.');
          const digest = classifyDigestMessage({ id: mail.id, subject: mail.subject, snippet: mail.text || mail.snippet });
          detail = digest.category === 'security' ? digest.subject : 'From ' + clean(mail.from, 80) + '. ' + digest.subject + '. ' + digest.excerpt;
        } else if (kind === 'event' && source!.eventRange) {
          const {from,to}=source!.eventRange;
          const page = await this.sources.calendar.list(owner,from,to,source!.eventPage,signal);
          const event=page.items.find(e=>e.id===row.id);
          if (!event) return safeReply('That Calendar event is no longer in the current result. List Calendar again.');
          detail=clean(event.title,90)+'. '+(event.allDay?'All day '+event.start:fmt(event.start,zone)+' to '+fmt(event.end,zone));
        } else if (kind === 'memory') {
          const memory = await this.sources.memory.get(owner, row.id);
          detail = clean(memory.title, 100) + '. ' + clean(memory.content, 500);
        } else if (kind === 'reminder') {
          const current = (await this.sources.reminders.pendingReminders(owner, now)).find(r => r.id === row.id);
          if (!current) return safeReply('That reminder is no longer pending.');
          detail = 'Reminder at ' + fmt(current.at, zone);
        }
        await check(); signal.throwIfAborted();
        if (kind === 'email' && await this.sources.gmail.currentBinding(owner) !== source!.binding ||
            kind === 'event' && await this.sources.calendar.currentConnection(owner) !== source!.binding) return safeReply('Source authorization changed. Ask again.');
        await check();
        remember({...source!, selected: index});
        return safeReply(detail);
      }
      if (!freshRange && !moreUnread && (ordinal !== undefined || selected && !/\bmy\b/.test(text))) return safeReply('List ' + label(kind) + ' first.');
      let result: SourceState = { kind, entries: [] };
      let incomplete = false;
      if (kind === 'email') {
        const binding = await this.sources.gmail.currentBinding(owner);
        const paging = moreUnread && !freshRange;
        if (!binding || paging && (source?.binding !== binding || !source.cursor || !source.window || /\bunread\b/.test(text) && !source.window.unreadOnly)) return safeReply(paging ? 'No further authorized unread page. Start a fresh inbox query.' : 'Gmail is not connected.');
        // Reuse the full validated filter grammar; never silently drop an
        // unsupported date/sender/operator. A relative week is explicit rolling.
        const normalized = text;
        let parsed = filteredGmailIntent(normalized);
        let referenceWindow:InboxWindow|undefined;
        if(/^(?:show|find|list|read)(?: me)? (?:all )?(?:unread )?emails? from (?:this|that|the same) sender$/i.test(text)) {
          const candidates=source?.binding===binding?(source.selected!==undefined?[source.entries[source.selected]?.sender]:source.entries.map(e=>e.sender)):[];
          const unique=[...new Set(candidates)];
          if(unique.length!==1||!unique[0])return safeReply('Specify the exact sender email address. No email was accessed.');
          referenceWindow=source?.window;
          if(!referenceWindow)return safeReply('List the sender in a fresh Gmail query first.');
          parsed={kind:'gmail',scope:/\bunread\b/.test(text)?'unread':'recent',filters:{...referenceWindow.filters,sender:unique[0]}};
        }
        const explicitFilter = unsupportedFilter || /\b(?:from|between|since|before|after|on (?=\d|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|subject|yesterday|last|past|tomorrow|this week|next week)\b/.test(text);
        if (!paging && explicitFilter && !parsed) return safeReply('Specify a valid past date range or an exact sender email address. No broader private query was sent.');
        const historical = parsed?.history ? historyWindow(parsed.history, now, zone) : undefined;
        if (parsed?.history && !historical) return safeReply('Choose a valid past date range. No email was accessed.');
        const unread = parsed ? ['unread','unreadToday'].includes(parsed.scope ?? '') : /\bunread\b/.test(text);
        const today = parsed ? ['today','unreadToday'].includes(parsed.scope ?? '') : /\btoday\b/.test(text);
        const to = referenceWindow?.to ?? historical?.to ?? (parsed?.period === 'yesterday' ? localDayStart(zone,now) : now);
        const from = referenceWindow?.from ?? historical?.from ?? (parsed?.period === 'yesterday' ? localDayStart(zone,new Date(+to-1)) :
          today ? localDayStart(zone,now) : parsed?.period === 'week' ? new Date(+now-7*86400000) : new Date(0));
        const bounded = !!referenceWindow&&!referenceWindow.latest||!!historical || !!parsed?.period || today;
        const scopeLabel = paging ? source!.scopeLabel : [referenceWindow?'original query window':historical?.label ?? (parsed?.period==='yesterday' ? 'yesterday' : parsed?.period==='week' ? 'last 7 days' : today ? 'today' : 'inbox'), parsed?.filters?.sender ? 'from '+parsed.filters.sender : '', parsed?.filters?.subject ? 'subject '+parsed.filters.subject : ''].filter(Boolean).join(', ');
        const window: InboxWindow = paging ? {...source!.window!, cursor: source!.cursor, expectedBinding: binding} : {
          from,to,limit:5,unreadOnly:unread,includeSender:true, ...(parsed?.filters ? {filters:parsed.filters} : {}),
          ...(unread ? {oldestUnread:true,historical:true} : bounded ? {historical:true} : {latest:true}), expectedBinding:binding
        };
        const focus = paging||referenceWindow ? source!.focus : parsed?.focus;
        await check();
        const scan = await this.sources.gmail.scanInbox(owner, window, signal, async () => { await check(); return true; });
        result = { kind, binding, window: {...window,cursor:undefined}, cursor: scan.next, scopeLabel, focus, entries: scan.items.slice(0,5).flatMap(m => {
          const d = classifyDigestMessage(m); return focus && !focusMatches(d,focus) ? [] : [{id:m.id,label:clean(d.subject,90),detail:clean((parsed?.includeSender&&m.from?'From '+m.from+'. ':'')+d.excerpt,180),sender:d.category==='security'?undefined:senderAddress(m.from??'')}];
        }) };
        incomplete = !scan.complete;
        if (await this.sources.gmail.currentBinding(owner) !== binding) return safeReply('Gmail authorization changed. Ask again.');
      } else if (kind === 'event') {
        const binding = await this.sources.calendar.currentConnection(owner);
        if (!binding) return safeReply('Calendar is not connected.');
        const paging = moreUnread && !freshRange;
        if (paging && (source?.binding !== binding || !source.eventRange || !source.eventNext && source.offset === undefined)) return safeReply('No further authorized Calendar page. Start a fresh query.');
        const today = localDayStart(zone,now), tomorrow = nextRun('00:00',zone,now);
        const normalized = text;
        const parsed = parseHistorySuffix(normalized) ?? (/\blast (?:7|seven) days$/.test(normalized) ? {history:{days:7},rest:normalized.replace(/ (?:from |in |over )?(?:the )?last (?:7|seven) days$/,'')} : null);
        let historic = parsed ? historyWindow(parsed.history,now,zone) : undefined;
        const week=/^(?:(?:show|list|check|read|find|give me|tell me about|what (?:were|are)) (?:me )?(?:my |the )?(?:calendar(?: events)?|meetings?|appointments?|events?|schedule)) (this|next) week$/i.exec(normalized);
        if(week){
          const local=new Date(localDate(zone,now)+'T00:00:00Z'),monday=new Date(+local-((local.getUTCDay()+6)%7)*86400000+(week[1]==='next'?7*86400000:0));
          // nextRun walks local day boundaries; no fixed-offset DST assumption.
          const beginDay=monday.toISOString().slice(0,10);
          const from=historyBoundary(beginDay,zone);
          if(localDate(zone,from)!==beginDay)return safeReply('Specify exact Calendar dates; the local week could not be resolved.');
          let to=from;for(let i=0;i<7;i++)to=nextRun('00:00',zone,to);
          historic={from,to,label:week[1]+' calendar week ('+zone+')'};
        }
        if(!paging && parsed && !/^(?:(?:show|list|check|read|find|give me|tell me about|what (?:were|are)) (?:me )?(?:my |the )?(?:calendar(?: events)?|meetings?|appointments?|events?|schedule))$/i.test(parsed.rest))
          return safeReply('Specify one Calendar source and date range. No broader query was sent.');
        if (!paging && (unsupportedFilter || parsed && !historic || /\b(?:from|between|since|before|after|on (?=\d|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|last|past|this week|next week)\b/.test(text) && !historic)) return safeReply('Choose a valid Calendar date range of up to one year. No broader query was sent.');
        const yesterday = /\byesterday\b/.test(text), tomorrowOnly = /\btomorrow\b/.test(text), todayOnly = /\btoday\b/.test(text);
        const eventRange = paging ? source!.eventRange! : historic ? {from:historic.from,to:historic.to} : {
          from:yesterday?localDayStart(zone,new Date(+today-1)):tomorrowOnly?tomorrow:todayOnly?today:now,
          to:yesterday?today:tomorrowOnly?nextRun('00:00',zone,tomorrow):todayOnly?tomorrow:new Date(+now+7*86400000)};
        if (+eventRange.to-+eventRange.from>366*86400000+3600000) return safeReply('Choose a valid Calendar date range of up to one year.');
        const scopeLabel = paging ? source!.scopeLabel : historic?.label ?? (yesterday?'yesterday':tomorrowOnly?'tomorrow':todayOnly?'today':'next seven days');
        const offset = paging ? source!.offset ?? 0 : 0;
        const eventPage = paging ? (offset ? source!.eventPage : source!.eventNext) : undefined;
        await check();
        const page = await this.sources.calendar.list(owner,eventRange.from,eventRange.to,eventPage,signal);
        const items = page.items;
        if(paging&&offset>0&&items.slice(offset-5,offset).map(e=>e.id).join(',')!==source!.entries.map(e=>e.id).join(','))
          return safeReply('That Calendar page changed. Start a fresh query.');
        const moreInPage = items.length > offset+5;
        result = {kind,binding,eventRange,eventPage,eventNext:page.nextPageToken && page.nextPageToken !== eventPage ? page.nextPageToken : undefined,offset:moreInPage?offset+5:undefined,scopeLabel,
          entries:items.slice(offset,offset+5).map(e=>({id:e.id,label:clean(e.title,90),detail:e.allDay?'All day '+e.start:fmt(e.start,zone)+' to '+fmt(e.end,zone)}))};
        incomplete = moreInPage || !!page.nextPageToken;
        if (await this.sources.calendar.currentConnection(owner) !== binding) return safeReply('Calendar authorization changed. Ask again.');
      } else if (kind === 'reminder' || kind === 'memory') {
        const paging = moreUnread && !freshRange;
        if (paging && source?.offset === undefined) return safeReply('No further authorized page. Start a fresh query.');
        const offset = paging ? source!.offset! : 0;
        const rows: Entry[] = kind === 'reminder' ?
          (await this.sources.reminders.pendingReminders(owner,now)).map(r=>({id:r.id,label:'Reminder',detail:fmt(r.at,zone)})) :
          (await this.sources.memory.list(owner)).map(r=>({id:r.id,label:clean(r.title,90),detail:''}));
        if (paging && rows.slice(offset-5,offset).map(r=>r.id).join(',') !== source!.entries.map(r=>r.id).join(','))
          return safeReply('That result changed. Start a fresh query.');
        result.entries=rows.slice(offset,offset+5);
        incomplete=rows.length>offset+5;
        if(incomplete) result.offset=offset+5;
      }
      await check(); signal.throwIfAborted();
      if (result.entries.length === 1 || /\bnext (?:meeting|event|appointment|reminder)\b/.test(text) && result.entries.length) result.selected = 0;
      remember(result);
      if (!result.entries.length) return safeReply('No items returned from ' + label(kind) + (incomplete ? '. Retrieval was incomplete.' : '.'));
      const entries = result.entries.map((r,i)=>(i+1)+'. '+r.label+(r.detail && kind!=='email' ? ', '+r.detail : '')).join('. ');
      return safeReply(label(kind)+(result.scopeLabel ? ' ('+result.scopeLabel+')' : '')+': '+entries+(incomplete ? '. Limited results; more may be available.' : ''));
    } catch {
      await check(); signal.throwIfAborted();
      return safeReply(label(kind)+' is unavailable. Ask again or open Buddy.');
    }
  }
}

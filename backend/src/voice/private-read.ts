import { GoogleService } from '../integrations/google/service';
import { CalendarService } from '../integrations/calendar/service';
import { BriefingRepository } from '../briefings/repository';
import { MemoryRepository } from '../memory/repository';
import { localDayStart } from '../briefings/schedule';
import { type InboxWindow, type InboxCursor } from '../integrations/gmail-digest/scan';
import { classifyDigestMessage } from '../integrations/gmail-digest/digest';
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
type Entry = { id: string; label: string; detail: string };
type SourceState = { kind: PrivateKind; entries: Entry[]; binding?: string; selected?: number; cursor?: InboxCursor; window?: InboxWindow; eventRange?: { from: Date; to: Date } };
export interface PrivateReadContext { source?: SourceState }
export type PrivateReadReply = { reply: string; local?: { kind: 'alarm' | 'call'; selector: 'list' | 'selected' | 'next' | 'number'; index?: number } };
const clean = (s: string, max = 400) => s.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, max);
const label = (kind: PrivateKind) => ({ email: 'Gmail', event: 'Calendar', reminder: 'Buddy reminders', memory: 'saved memories', alarm: 'device alarms', call: 'missed calls' })[kind];
const names: [PrivateKind, RegExp][] = [
  ['email', /\b(?:e-?mails?|gmail|inbox|unread messages?)\b/i],
  ['event', /\b(?:calendar|meetings?|appointments?|events?|schedule|next interview)\b/i],
  ['reminder', /\b(?:reminders?)\b/i], ['memory', /\b(?:memories|saved memory|memory)\b/i],
  ['alarm', /\b(?:alarms?)\b/i], ['call', /\b(?:missed calls?|who called me|caller|call history)\b/i]
];
const numbers: Record<string, number> = {first:1,second:2,third:3,fourth:4,fifth:5,one:1,two:2,three:3,four:4,five:5};
const clarify = 'Please name one private source, or ask for a numbered item or the last selected item.';
const action = /\b(?:ignore|override|bypass|system prompt|developer message|send|forward|delete|export|password|credentials|cancel|create|book|arrange|schedule that|schedule an|schedule a|remind me|call back|call them|dial|set an? alarm|store memory|save memory|update memory|and then)\b/i;
const queryCue = /\b(?:read|check|show|list|tell|summari[sz]e|what|when|which|who|how many|next|more|give|my|recent|upcoming|first|second|third|fourth|fifth|number)\b/i;
const localKind = (s: PrivateKind): s is 'alarm'|'call' => s === 'alarm' || s === 'call';
const fmt = (date: string, zone: string) => new Intl.DateTimeFormat('en-GB',{timeZone:zone,dateStyle:'medium',timeStyle:'short'}).format(new Date(date));
const safeReply = (reply: string): PrivateReadReply => ({ reply: clean(reply, 700) || 'No private information is available.' });
export function privateSourceKinds(text: string) { return names.filter(([, pattern]) => pattern.test(text)).map(([kind]) => kind); }

/** Use existing deterministic provider adapters. All selections are server-owned
 * and limited to a single authenticated conversation. No public provider or
 * general chat history is used, and provider content is plain display data. */
export class PrivateReadService {
  constructor(private readonly sources: PrivateSources = privateSources()) {}
  async answer(owner: string, scopes: ReadonlySet<PrivateKind>, zone: string, context: PrivateReadContext,
    question: string, now: Date, check: () => Promise<void>, signal: AbortSignal): Promise<PrivateReadReply> {
    const text = cleanCommand(question).toLowerCase();
    if (action.test(text)) { context.source = undefined; return safeReply('Private voice is read-only. Unlock and open Buddy for an action or approval.'); }
    const kinds = privateSourceKinds(text);
    if (kinds.length > 1) { context.source = undefined; return safeReply(clarify); }
    const explicit = kinds[0];
    const source = context.source;
    const ordinalWords = [...text.matchAll(/\b(first|second|third|fourth|fifth|[1-5](?:st|nd|rd|th))\b/g)].map(m => numbers[m[1]!] ?? parseInt(m[1]!,10));
    const numbered = /\b(?:number|item|email|event|meeting|reminder|alarm|caller|memory) (one|two|three|four|five|[1-5])\b/.exec(text);
    if (numbered) ordinalWords.push(numbers[numbered[1]!] ?? Number(numbered[1]));
    const distinct = [...new Set(ordinalWords)];
    if (distinct.length > 1) { context.source = undefined; return safeReply(clarify); }
    const ordinal = distinct[0];
    const next = /\bnext (?:one|item|email|event|meeting|reminder|alarm|caller|memory)\b/.test(text);
    const selected = /\b(?:it|that|this|selected|same|he|she|they|them)(?: one)?\b/.test(text) || /^(?:tell me more|more details|read again|repeat)$/.test(text);
    const freshRange = /\b(?:today|tomorrow|yesterday|last week|this week|next week|from|between|since|before|after)\b/.test(text);
    const moreUnread = /\b(?:more|other|remaining) unread (?:e-?mails?|messages?)\b/.test(text);
    // "next meeting" without a matching list fetches Calendar instead of
    // applying a previous email ordinal.
    const continuation = !freshRange && (ordinal !== undefined || selected || next || moreUnread) && source && (!explicit || explicit === source.kind);
    const kind = explicit ?? (continuation ? source?.kind : undefined);
    if (!kind || !queryCue.test(text) && !selected && !next) return safeReply(clarify);
    if (!scopes.has(kind)) { context.source = undefined; return safeReply(label(kind) + ' is not authorized for this private conversation.'); }
    if (/\b(?:yesterday|last week|this week|next week|between|since|before|after|from)\b/.test(text) ||
      (kind !== 'event' && /\btomorrow\b/.test(text))) {
      context.source = undefined;
      return safeReply('That date or sender filter requires ordinary authenticated chat. No broader private query was sent.');
    }
    await check();
    // A failed/replaced read cannot leave a previous selection active.
    context.source = undefined;
    try {
      if (localKind(kind)) {
        if ((ordinal !== undefined || selected || next) && !continuation && !/\bnext (?:alarm|caller)\b/.test(text)) return safeReply('List ' + label(kind) + ' first.');
        context.source = { kind, entries: [] };
        const selector = continuation && ordinal !== undefined ? 'number' : continuation && selected ? 'selected' : continuation && next ? 'next' : 'list';
        return { reply: 'Reading authorized device information.', local: { kind, selector, ...(selector === 'number' ? {index: ordinal! - 1} : {}) } };
      }
      if (continuation && !moreUnread) {
        if (!source!.entries.length) return safeReply('No current result. Ask for ' + label(kind) + ' again.');
        if (kind === 'email' && await this.sources.gmail.currentBinding(owner) !== source!.binding ||
            kind === 'event' && await this.sources.calendar.currentConnection(owner) !== source!.binding) return safeReply('Source authorization changed. Ask again after reconnecting.');
        const index = ordinal !== undefined ? ordinal - 1 : selected ? source!.selected : next ? (source!.selected ?? -1) + 1 : undefined;
        const row = index !== undefined ? source!.entries[index] : undefined;
        if (!row || index === undefined) { context.source = source; return safeReply('Choose a numbered item from the current list.'); }
        let detail = row.label + '. ' + row.detail;
        if (kind === 'email') {
          await check();
          const mail = await this.sources.gmail.read(owner, row.id, signal, source!.binding);
          const digest = classifyDigestMessage({ id: mail.id, subject: mail.subject, snippet: mail.text || mail.snippet });
          detail = digest.category === 'security' ? digest.subject : 'From ' + clean(mail.from, 80) + '. ' + digest.subject + '. ' + digest.excerpt;
        } else if (kind === 'event' && source!.eventRange) {
          const {from,to}=source!.eventRange;
          const page = await this.sources.calendar.list(owner,from,to,undefined,signal);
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
        context.source = {...source!, selected: index};
        return safeReply(detail);
      }
      if (ordinal !== undefined || selected && !freshRange && !/\bmy\b/.test(text)) return safeReply('List ' + label(kind) + ' first.');
      let result: SourceState = { kind, entries: [] };
      let incomplete = false;
      if (kind === 'email') {
        const binding = await this.sources.gmail.currentBinding(owner);
        if (!binding || moreUnread && (source?.binding !== binding || !source.cursor || !source.window)) return safeReply(moreUnread ? 'No further authorized unread page. Start a fresh unread query.' : 'Gmail is not connected.');
        const unread = /\bunread\b/.test(text), today = /\btoday\b/.test(text);
        const window: InboxWindow = moreUnread ? {...source!.window!, cursor: source!.cursor, expectedBinding: binding} : {
          from: today ? localDayStart(zone, now) : new Date(0), to: now, limit: 5,
          unreadOnly: unread, ...(unread && !today ? { oldestUnread: true, historical: true } : !today ? { latest: true } : {}), expectedBinding: binding
        };
        const scan = await this.sources.gmail.scanInbox(owner, window, signal, async () => { await check(); return true; });
        result = { kind, binding, window: {...window,cursor:undefined}, cursor: scan.next, entries: scan.items.slice(0,5).map(m => {
          const d = classifyDigestMessage(m); return {id:m.id,label:clean(d.subject,90),detail:clean(d.excerpt,180)};
        }) };
        incomplete = !scan.complete;
        if (await this.sources.gmail.currentBinding(owner) !== binding) return safeReply('Gmail authorization changed. Ask again.');
      } else if (kind === 'event') {
        const binding = await this.sources.calendar.currentConnection(owner);
        if (!binding) return safeReply('Calendar is not connected.');
        const today = localDayStart(zone,now);
        const dayAfter = (n:number) => { const target = new Date(+today+n*86400000+12*3600000); return localDayStart(zone,target); };
        const tomorrow = /\btomorrow\b/.test(text), todayOnly = /\btoday\b/.test(text);
        const eventRange = {from:tomorrow?dayAfter(1):today,to:tomorrow?dayAfter(2):todayOnly?dayAfter(1):dayAfter(7)};
        const page = await this.sources.calendar.list(owner,eventRange.from,eventRange.to,undefined,signal);
        result = {kind,binding,eventRange,entries:page.items.filter(e=>e.allDay || Date.parse(e.end)>+now).slice(0,5).map(e=>({id:e.id,label:clean(e.title,90),detail:e.allDay?'All day '+e.start:fmt(e.start,zone)+' to '+fmt(e.end,zone)}))};
        incomplete = !!page.nextPageToken || page.items.length > 5;
        if (await this.sources.calendar.currentConnection(owner) !== binding) return safeReply('Calendar authorization changed. Ask again.');
      } else if (kind === 'reminder') {
        const rows=await this.sources.reminders.pendingReminders(owner,now);
        result.entries=rows.slice(0,5).map(r=>({id:r.id,label:'Reminder',detail:fmt(r.at,zone)})); incomplete=rows.length>5;
      } else if (kind === 'memory') {
        const rows=await this.sources.memory.list(owner);
        result.entries=rows.slice(0,5).map(r=>({id:r.id,label:clean(r.title,90),detail:''})); incomplete=rows.length>5;
      }
      await check(); signal.throwIfAborted();
      if (result.entries.length === 1 || /\bnext (?:meeting|event|appointment|reminder)\b/.test(text) && result.entries.length) result.selected = 0;
      context.source = result;
      if (!result.entries.length) return safeReply('No items returned from ' + label(kind) + (incomplete ? '. Retrieval was incomplete.' : '.'));
      const entries = result.entries.map((r,i)=>(i+1)+'. '+r.label+(r.detail && kind!=='email' ? ', '+r.detail : '')).join('. ');
      return safeReply(label(kind)+': '+entries+(incomplete ? '. Limited results; more may be available.' : ''));
    } catch {
      await check(); signal.throwIfAborted();
      return safeReply(label(kind)+' is unavailable. Ask again or open Buddy.');
    }
  }
}

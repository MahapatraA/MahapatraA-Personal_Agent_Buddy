import { createHash } from 'node:crypto';
import { validTimezone } from '../briefings/schedule';
import { resolveWallTime } from '../integrations/calendar/event';
import { normalizeNamedDate } from '../integrations/calendar/date-time';
import type { CalendarEvent } from '../integrations/calendar/client';
import type { GmailDigest } from '../integrations/gmail-digest/digest';
import type { GmailFocus } from '../integrations/gmail-digest/filters';
import type { InboxWindow, InboxCursor } from '../integrations/gmail-digest/scan';

// Server-only data from a completed local read. Explicit fresh-result views
// project only previously displayed fields; never expose this object, IDs, bindings,
// cursor or private data to a model, approval payload or public web query.
export type EventCue = { kind: 'interview' | 'assessment'; date?: string; time?: string; zone?:string; duration?:number };
const explicitTime = /^(?:on|for) (\d{4}-\d{2}-\d{2})(?: at)? ((?:[01]?\d|2[0-3]):[0-5]\d(?: ?(?:am|pm))?|(?:0?[1-9]|1[0-2]) ?(?:am|pm))(?:\s+([A-Za-z_]+(?:\/[A-Za-z_+-]+)+|UTC|GMT|[+-]\d{2}:?\d{2}|[A-Z]{2,5}))?$/i;
function cue(kind: EventCue['kind'], timing: string | undefined, evidence:string): EventCue {
  const literal=timing??'';
  const candidates=[literal,normalizeNamedDate(literal.replace(/^(?:on|for) /i,''))].map(s=>/^\d{4}-/.test(s)?'on '+s:s);
  const match = candidates.map(s=>explicitTime.exec(s.replace(/, at /i,' at '))).find(Boolean);
  if (!match) return { kind };
  const [, date, time, zoneRaw] = match;
  const parsed = new Date(date + 'T00:00:00Z');
  if (!Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== date) return { kind };
  // Recognize only explicit duration in the same bounded evidence, never a default.
  const durationMatch=[...evidence.matchAll(/\b(?:for|duration(?: is|:)?) (\d{1,3}) (minutes?|mins?|hours?|hrs?)\b/gi)];
  const duration=durationMatch.length===1?Number(durationMatch[0][1])*(/^h/i.test(durationMatch[0][2])?60:1):0;
  const zone=zoneRaw?(zoneRaw.toUpperCase()==='GMT'||zoneRaw.toUpperCase()==='UTC'?'UTC':zoneRaw):undefined;
  return { kind, date, time:time.toLowerCase(), ...(zone?{zone}:{}),...(duration>=1&&duration<=480?{duration}:{}) };
}
// Resolve the exact source zone when stated, not the viewer's timezone. For
// an unzoned/ambiguous cue the caller must explicitly confirm the source zone.
export function cueInstant(cue:Omit<EventCue,'kind'> & {kind:EventCue['kind']|'reminder'}, confirmedZone?:string):Date|null {
  if(!cue.date||!cue.time)return null;
  const day=Date.parse(cue.date+'T00:00:00Z');
  if(!Number.isFinite(day)||new Date(day).toISOString().slice(0,10)!==cue.date)return null;
  const match=/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(cue.time);
  if(!match)return null;
  let hour=Number(match[1]);const minute=Number(match[2]??0);
  if(match[3]){if(hour<1||hour>12)return null;hour=hour%12+(match[3].toLowerCase()==='pm'?12:0);}
  else if(!match[2]||hour>23)return null;
  if(minute>59)return null;
  const source=confirmedZone??cue.zone;
  if(!source)return null;
  if(/^[+-]\d{2}:?\d{2}$/.test(source)){
    const digits=source.slice(1).replace(':',''), h=Number(digits.slice(0,2)),m=Number(digits.slice(2));
    if(h>14||m>59||h===14&&m>0)return null;
    const utc=Date.parse(cue.date+'T'+String(hour).padStart(2,'0')+':'+String(minute).padStart(2,'0')+':00Z');
    return new Date(utc-(source[0]==='+'?1:-1)*(h*60+m)*60000);
  }
  if(source!=='UTC'&&!source.includes('/')||!validTimezone(source))return null;
  return resolveWallTime(cue.date,hour,minute,source);
}
export type GmailResultContext = {
  kind: 'gmail';
  bindingId: string;
  window: Omit<InboxWindow, 'from' | 'to' | 'cursor' | 'expectedBinding'> & { from: string; to: string };
  focus?: GmailFocus;
  sourceRevision?:string;
  next?: InboxCursor;
  // Aggregate counters only; continuation may retain bounded binding-salted ID hashes, never raw email text or identifiers.
  totals?: Pick<GmailDigest, 'scanned' | 'counts' | 'actionCount' | 'matched'>;
  // Only typed events evidenced in the displayed digest; no raw email text.
  events: EventCue[][];
  senders?: (string|null)[];
  // Bounded exact read handles for explicit user-visible results only, never model inputs.
  refs?: ReadHandle[];
  selected?:number;
  // Only for explicit unified briefing reads; bounded and expires with this run.
  fresh?: { revision: string; digest: Pick<GmailDigest, 'from'|'to'|'scanned'|'complete'|'counts'|'highlights'|'actionCount'|'presentationComplete'> };
};
export type CalendarResultContext = {kind:'calendar';bindingId:string;fresh:{revision:string;events:CalendarEvent[];truncated:boolean;window:{from:string;to:string;label:string;next:string|null}}};
// A completed/failed fresh attempt with no authorized data still supersedes the old list.
export type UnavailableQueryContext={kind:'fresh-unavailable';source:'gmail'|'calendar';fresh?:never};
export type OrdinaryEmailCue={bindingId:string;cue:EventCue;request:string};
export type EmailDraftContext={kind:'email-draft';draft:import('../briefings/reference').EmailActionDraft;sessionId:string;actionsGrant:string;zone:string;fresh?:never}&(
  {reference:import('../briefings/reference').BriefingReference;revision:string;ordinary?:never}|{ordinary:OrdinaryEmailCue;reference?:never;revision?:never});
export type ReadHandle={id:string|null;words:string[]};
export type CalendarPageContext={kind:'calendar-page';bindingId:string;refs:ReadHandle[];times?:{start:string;allDay:boolean}[];selected?:number;window:{from:string;to:string;label:string;page?:string;next?:string|null};fresh?:never};
export type ProposalContext={kind:'proposal-fields';fields:import('./semantic-intent').ProposalFields;sessionId:string;actionsGrant:string;zone:string;fresh?:never};
export type ToolResultContext=ProposalContext|import('../briefings/saved-chat').SavedChat|GmailResultContext|CalendarResultContext|CalendarPageContext|UnavailableQueryContext|EmailDraftContext;
const nameWords=(value:string)=>[...new Set(value.toLowerCase().match(/[\p{L}\p{N}]+/gu)??[])].filter(w=>w.length>1&&!['the','email','event','meeting','appointment'].includes(w)).slice(0,24);
const hashWords=(binding:string,value:string)=>nameWords(value).map(w=>createHash('sha256').update(binding+':'+w).digest('hex'));
export function readHandle(binding:string,id:string|null,name:string):ReadHandle{return {id,words:hashWords(binding,name)};}
export function selectReadHandle(context:GmailResultContext|CalendarPageContext,selector:string):number|null{
  const rows=context.refs??[], q=selector.toLowerCase();
  const words=['first','second','third','fourth','fifth','sixth','seventh','eighth','ninth','tenth'];
  const ordinal=/^(?:the )?(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|10|[1-9])(?: one| item| email| event| meeting| appointment)?$/.exec(q);
  if(ordinal){const index=/^\d/.test(ordinal[1])?Number(ordinal[1])-1:words.indexOf(ordinal[1]);return rows[index]?.id?index:null;}
  if(/^(?:it|that|this|that one|this one|the same one|again)$/.test(q))return rows[context.selected??(rows.length===1?0:-1)]?.id?context.selected??0:null;
  const wanted=hashWords(context.bindingId,q),matches=rows.map((r,i)=>({r,i})).filter(({r})=>r.id&&wanted.length&&wanted.every(w=>r.words.includes(w)));
  return matches.length===1?matches[0].i:null;
}
export function freshGmailContext(context:GmailResultContext,digest:GmailDigest,revision:string):GmailResultContext{
  const {from,to,scanned,complete,counts,highlights,actionCount,presentationComplete}=digest;
  return {...context,sourceRevision:revision,fresh:{revision,digest:{from,to,scanned,complete,counts,highlights:highlights.slice(0,10),actionCount,presentationComplete}}};
}

export function gmailResultContext(digest: GmailDigest, window: InboxWindow, focus?: GmailFocus, preceding?: GmailResultContext['totals']): GmailResultContext | undefined {
  if (!digest.bindingId) return undefined;
  const { from, to, cursor: _cursor, expectedBinding: _binding, ...query } = window;
  const totals = window.aggregate ? {
    scanned: digest.scanned + (preceding?.scanned ?? 0),
    counts: Object.fromEntries(Object.entries(digest.counts).map(([key, n]) => [key, n + (preceding?.counts[key as keyof GmailDigest['counts']] ?? 0)])) as GmailDigest['counts'],
    actionCount: (digest.actionCount ?? 0) + (preceding?.actionCount ?? 0),
    ...(focus ? { matched: (digest.matched ?? 0) + (preceding?.matched ?? 0) } : {})
  } : undefined;
  return { kind: 'gmail', bindingId: digest.bindingId,
    ...(totals ? { totals } : {}),
    window: { ...query, from: from.toISOString(), to: to.toISOString() },
    ...(focus ? { focus } : {}), ...(digest.next ? { next: digest.next } : {}),
    senders:digest.highlights.map(item=>item.sender??null),
    refs:digest.highlights.map(item=>readHandle(digest.bindingId!,item.messageId??null,item.subject)),
    events: digest.highlights.map(item => item.actions?.flatMap(action =>
      action.kind === 'interview' || action.kind === 'assessment' ? [cue(action.kind, action.timing,action.evidence)] : []) ?? []) };
}
export function continuation(context: GmailResultContext): InboxWindow | null {
  if (!context.next) return null;
  const { from, to, ...query } = context.window;
  return { ...query, from: new Date(from), to: new Date(to), cursor: context.next, expectedBinding: context.bindingId };
}

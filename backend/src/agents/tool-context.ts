import { normalizeNamedDate } from '../integrations/calendar/date-time';
import type { CalendarEvent } from '../integrations/calendar/client';
import type { GmailDigest } from '../integrations/gmail-digest/digest';
import type { GmailFocus } from '../integrations/gmail-digest/filters';
import type { InboxWindow, InboxCursor } from '../integrations/gmail-digest/scan';

// Server-only data from a completed local read. Explicit fresh-result views
// project only previously displayed fields; never expose this object, IDs, bindings,
// cursor or private data to a model, approval payload or public web query.
export type EventCue = { kind: 'interview' | 'assessment'; date?: string; time?: string };
const explicitTime = /^(?:on|for) (\d{4}-\d{2}-\d{2})(?: at)? ((?:[01]?\d|2[0-3]):[0-5]\d(?: ?(?:am|pm))?|(?:0?[1-9]|1[0-2]) ?(?:am|pm))$/i;
function cue(kind: EventCue['kind'], timing: string | undefined): EventCue {
  const literal=timing??'';
  const normalized=normalizeNamedDate(literal.replace(/^(on|for) /i,'$1 ')).replace(/^([0-9]{4}-)/,'on $1');
  const candidates=[literal,normalized,normalizeNamedDate(literal.replace(/^(?:on|for) /i,''))].map(s=>/^\d{4}-/.test(s)?'on '+s:s);
  const match = candidates.map(s=>explicitTime.exec(s.replace(/, at /i,' at '))).find(Boolean);
  if (!match) return { kind };
  const [, date, time] = match;
  const parsed = new Date(date + 'T00:00:00Z');
  if (!Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== date) return { kind };
  return { kind, date, time: time.toLowerCase() };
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
  // Only for explicit unified briefing reads; bounded and expires with this run.
  fresh?: { revision: string; digest: Pick<GmailDigest, 'from'|'to'|'scanned'|'complete'|'counts'|'highlights'|'actionCount'|'presentationComplete'> };
};
export type CalendarResultContext = {kind:'calendar';bindingId:string;fresh:{revision:string;events:CalendarEvent[];truncated:boolean;window:{from:string;to:string;label:string;next:string|null}}};
// A completed/failed fresh attempt with no authorized data still supersedes the old list.
export type UnavailableQueryContext={kind:'fresh-unavailable';source:'gmail'|'calendar';fresh?:never};
export type ToolResultContext=GmailResultContext|CalendarResultContext|UnavailableQueryContext;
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
    events: digest.highlights.map(item => item.actions?.flatMap(action =>
      action.kind === 'interview' || action.kind === 'assessment' ? [cue(action.kind, action.timing)] : []) ?? []) };
}
export function continuation(context: GmailResultContext): InboxWindow | null {
  if (!context.next) return null;
  const { from, to, ...query } = context.window;
  return { ...query, from: new Date(from), to: new Date(to), cursor: context.next, expectedBinding: context.bindingId };
}

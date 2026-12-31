const calendarDayPattern=String.raw`(?:day after tomorrow|today|tomorrow|(?:next |this )?(?:mon|tues|wednes|thurs|fri|satur|sun)day|in \d{1,3} (?:days?|weeks?)|\d{4}-\d{2}-\d{2})`;
export const contextualText=(raw:string)=>raw.trim().replace(/[.!?]+$/,'')
  .replace(/^(?:please |(?:can|could|would) you (?:please )?)/i,'')
  .replace(/^(?:put|pencil in|slot in) /i,'schedule ')
  .replace(/\bhalf an hour\b/gi,'30 minutes').replace(/\b(?:one|an?) hour\b/gi,'1 hour')
  .replace(/\b(?:ahead of|prior to) /i,'before ')
  .replace(/\b(?:give me a heads up|alert me|notify me|ping me) /i,'remind me ')
  .replace(/\b(?:change (?:the )?duration to|make it last) /i,'duration ')
  .replace(/ (?:to|into|onto) my calendar/i,' on my calendar');
const correctedTime=new RegExp(String.raw`^(?:(?:actually,?|change it to|make it|move it to|on) )?(?:(`+calendarDayPattern+String.raw`) )?(?:at )?((?:[01]?\d|2[0-3]):[0-5]\d(?: ?(?:am|pm))?|(?:0?[1-9]|1[0-2]) ?(?:am|pm))(?: (UTC|GMT|[A-Za-z_]+(?:\/[A-Za-z_+-]+)+|[+-]\d{2}:?\d{2}))?(?: for (\d{1,3}) (minutes?|mins?|hours?|hrs?))?(?:,? (?:and )?remind me (\d{1,5}) (minutes?|mins?|hours?|hrs?) before)?$`,'i');
const dayOnly=new RegExp('^(?:actually |on )?('+calendarDayPattern+')$','i');
export function emailSlot(raw:string){
  const q=contextualText(raw);
  return correctedTime.test(q)||dayOnly.test(q)||
    /^(?:use (?:my|the device) time ?zone|(?:time ?zone(?: is)? |use )?(?:UTC|GMT|[A-Za-z_]+(?:\/[A-Za-z_+-]+)+|[+-]\d{2}:?\d{2})|(?:remind me |for |duration(?: is)? |make it )?\d{1,5} (?:minutes?|mins?|hours?|hrs?)(?: before| long| duration)?|cancel|never mind|forget it)$/i.test(q);
}
const timedRequest=/^((?:schedule|add|create|book) (?:(?:that|this|the) (interview|assessment)|it|that|this one)(?: (?:in|on) my calendar)?) (.+)$/i;
import type { Briefing, ChatInput, ChatResult } from './api';
import { briefingEmailFollowup, briefingNarration, briefingTopic, isBriefingStop } from './briefing-voice';

// Match only complete contextual requests so semantic routing cannot discard
// an explicitly stated duration or offset before the server sees it.
export function contextualActionIntent(raw:string):{mode:'calendar'|'reminder';kind?:string}|null{
  const text=contextualText(raw);
  const timed=timedRequest.exec(text);
  if(timed&&correctedTime.test(timed[3]))return {mode:'calendar',kind:timed[2]?.toLowerCase()};
  const relative=/^remind me \d{1,5} (?:minutes?|mins?|hours?|hrs?) before (?:(?:that|this|the) (interview|assessment|meeting|event|appointment)|it|that|this one)$/i.exec(text);
  const calendar=/^(?:schedule|add|create|book) (?:(?:that|this|the) (interview|assessment)|it|that|this one)(?: (?:in|on) my calendar)?(?: for \d{1,3} (?:minutes?|mins?|hours?|hrs?))?(?:(?:,? and|,? then|,)? remind me \d{1,5} (?:minutes?|mins?|hours?|hrs?) before(?: (?:it|that|the event))?)?$/i.exec(text);
  return relative?{mode:'reminder',kind:relative[1]?.toLowerCase()}:calendar?{mode:'calendar',kind:calendar[1]?.toLowerCase()}:null;
}

export type BriefingFollowup = { kind: 'stop' | 'unavailable' | 'stale' } |
  { kind: 'local' | 'draft' | 'ai'; text: string; emailDraftPending?:true;query?:{kind:'email'|'event';runId:string} } | { kind: 'action'; text: string; runId: string; emailDraftPending?:true;query?:{kind:'email'|'event';runId:string} };
type FollowupPort = {
  current: () => boolean;
  conversationId: () => string | undefined;
  create: () => Promise<{ id: string }>;
  remember: (id: string) => void;
  chat: (input: ChatInput) => Promise<ChatResult>;
  requestId: () => string;
  timezone: () => string;
  recovering?: boolean;
};

/** Local briefing text never enters the chat request. Only separately consented
 * user questions enter chat. Action-only turns stay local; unified turns restrict proposals. */
export async function briefingFollowup(item: Briefing, question: string, aiEnabled: boolean, port: FollowupPort, actionMode = false, memory = false, reference?: ChatInput['briefingReference'], freshQuery=false, queryContinuation?:string,briefingGmailSnapshot?:ChatInput['briefingGmailSnapshot']): Promise<BriefingFollowup> {
  if (!port.current()) return { kind: 'stale' };
  const text = question.trim();
  if (isBriefingStop(text)) return { kind: 'stop' };
  const detail = freshQuery?null:briefingEmailFollowup(item, text);
  if (detail !== null) return { kind: 'local', text: detail };
  const topic = freshQuery?null:briefingTopic(text);
  if (topic) return { kind: 'local', text: briefingNarration(item, topic) };
  if ((!aiEnabled && !actionMode) || !text) return { kind: 'draft', text };
  try {
    let id = port.conversationId();
    if (!id) {
      const created = await port.create();
      if (!port.current()) return { kind: 'stale' };
      id = created.id;
      port.remember(id);
    }
    if (!port.current()) return { kind: 'stale' };
    const result = await port.chat({ conversationId: id, requestId: port.requestId(), message: text,
      useMemory: aiEnabled && memory, allowActions: actionMode, deviceTimezone: port.timezone(), ...(reference ? {briefingReference: reference} : {}), ...(queryContinuation?{queryContinuation}:{}),...(briefingGmailSnapshot?{briefingGmailSnapshot}:{}), ...(aiEnabled ? { briefingUnified: true } : actionMode ? { briefingActionOnly: true } : {}) });
    if (!port.current()) return { kind: 'stale' };
    if (result.run.status !== 'completed' || (result.replayed && !port.recovering) || !result.message?.content) return { kind: 'unavailable' };
    const query=aiEnabled&&result.freshQuery?{kind:result.freshQuery,runId:result.run.id}:undefined;
    const draftFlag=result.emailDraftPending&&reference?{emailDraftPending:true as const}:{};
    return actionMode && (!aiEnabled || result.run.localCommand === 'calendar' || result.run.localCommand === 'reminder') ? { kind: 'action', text: result.message.content, runId: result.run.id,...draftFlag,...(query?{query}:{}) } : { kind: 'ai', text: result.message.content,...draftFlag,...(query?{query}:{}) };
  } catch { return { kind: port.current() ? 'unavailable' : 'stale' }; }
}

import { z } from 'zod';
import { resolveWallTime } from '../integrations/calendar/event';
import { resolveReminderTime } from '../agents/reminder-draft';
import { cueInstant,gmailResultContext,type EventCue } from '../agents/tool-context';
import type { GmailDigest } from '../integrations/gmail-digest/digest';
import type { RequestPlan } from '../agents/planner';
const savedReferenceSchema=z.strictObject({day:z.iso.date(),slot:z.string().regex(/^(?:legacy|[0-2]\d:[0-5]\d|manual-[0-9a-f-]{36})$/),index:z.number().int().min(0).max(49),kind:z.enum(['email','event']).optional()}).refine(r=>r.kind==='event'||r.index<10);
export const freshActionReference=z.strictObject({queryRunId:z.uuid(),kind:z.enum(['email','event']),index:z.number().int().min(0).max(9)});
export const briefingReferenceSchema=z.union([savedReferenceSchema,freshActionReference]);
export type BriefingReference=z.infer<typeof briefingReferenceSchema>;
const clarify=(content:string):RequestPlan=>({kind:'clarify',content:content+' Nothing was scheduled.'});
export type EmailActionDraft={mode:'calendar'|'reminder';cue:EventCue;sourceZone?:string;duration?:number;minutes?:number;corrected?:EventCue};
const wall=(at:Date,zone:string)=>{
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(at).map(p=>[p.type,p.value]));
  return parts.year+'-'+parts.month+'-'+parts.day+' at '+parts.hour+':'+parts.minute;
};
const collect=(draft:EmailActionDraft,content:string):RequestPlan=>({kind:'clarify',content:content+' Nothing was scheduled.',emailDraft:draft});
/** Only a live server-owned digest supplies source cues. Subsequent slot
 * messages are user-authored, validated, and never grant approval themselves. */
export function planBriefingReference(message:string,digest:GmailDigest,bindingId:string,index:number,zone:string,now:Date,previous?:EmailActionDraft):RequestPlan{
  const cues=gmailResultContext({...digest,bindingId},{from:new Date(digest.from),to:new Date(digest.to)})?.events[index]??[];
  if(cues.length!==1)return clarify('Choose an unambiguous saved interview or assessment.');
  const cue=cues[0]!;
  const sourceTitle=digest.highlights[index]?.subject.replace(/[\p{Cc}\p{Cf}]/gu,' ').trim().slice(0,94)||(cue.kind==='interview'?'Interview':'Assessment');
  return planEmailCue(message,cue,bindingId,sourceTitle,zone,now,previous);
}
// Only accept an entirely consumed user request. A contextual action is a
// proposal, not authority to copy arbitrary text or execute an approval.
export function parseEmailActionRequest(message:string){
  const q=message.trim().replace(/[.!?]+$/,'');
  const relative=/^remind me (\d{1,5}) (minutes?|mins?|hours?|hrs?) before (?:(?:that|this|the) (interview|assessment|meeting|event|appointment)|(it|that|this one))$/i.exec(q);
  const calendar=/^(?:schedule|add|create|book) (?:(?:that|this|the) (interview|assessment)|(it|that|this one))(?: (?:in|on) my calendar)?(?: for (\d{1,3}) (minutes?|mins?|hours?|hrs?))?(?:(?:,? and|,? then|,)? remind me (\d{1,5}) (minutes?|mins?|hours?|hrs?) before(?: (?:it|that|the event))?)?$/i.exec(q);
  const minutes=(n:string|undefined,unit:string|undefined)=>n===undefined?undefined:Number(n)*(/^h/i.test(unit??'')?60:1);
  if(relative)return {mode:'reminder' as const,kind:relative[3]?.toLowerCase(),minutes:minutes(relative[1],relative[2]),duration:undefined};
  if(calendar)return {mode:'calendar' as const,kind:calendar[1]?.toLowerCase(),minutes:minutes(calendar[5],calendar[6]),duration:minutes(calendar[3],calendar[4])};
  return null;
}
export function planEmailCue(message:string,cue:EventCue,bindingId:string,sourceTitle:string,zone:string,now:Date,previous?:EmailActionDraft):RequestPlan{
  const title=cue.kind==='interview'?'Interview':'Assessment';
  const q=message.trim().replace(/[.!?]+$/,'');
  let draft:EmailActionDraft;
  if(previous){
    if(previous.cue.kind!==cue.kind||previous.cue.date!==cue.date||previous.cue.time!==cue.time||previous.cue.zone!==cue.zone||previous.cue.duration!==cue.duration)return clarify('The original evidence changed. Select the email again.');
    draft={...previous,cue};
    if(/^(?:cancel|never mind|stop|forget it)$/i.test(q))return clarify('Interview action draft cancelled.');
    const timezone=/^(?:use (?:my|the device) time ?zone|(?:time ?zone(?: is)? |use )?(UTC|GMT|[A-Za-z_]+(?:\/[A-Za-z_+-]+)+|[+-]\d{2}:?\d{2}))$/i.exec(q);
    const duration=/^(?:for |duration(?: is)? )?(\d{1,3}) (minutes?|mins?|hours?|hrs?)(?: long| duration)?$/i.exec(q);
    const offset=/^(?:remind me )?(\d{1,5}) (minutes?|mins?|hours?|hrs?) before$/i.exec(q);
    if(timezone){
      const candidate=timezone[1]??zone;
      draft.sourceZone=/^(?:UTC|GMT)$/i.test(candidate)?'UTC':candidate;
      if(!cueInstant(draft.corrected??cue,draft.sourceZone))return collect(previous,'Specify the original time zone as UTC, an explicit offset, or an IANA zone such as Asia/Kolkata.');
    }else if(offset)draft.minutes=Number(offset[1])*(/^h/i.test(offset[2])?60:1);
    else if(duration&&draft.mode==='calendar'&&draft.duration===undefined)draft.duration=Number(duration[1])*(/^h/i.test(duration[2])?60:1);

    else{
      const correction=/^(?:(?:actually|change it to|make it) )?(\d{4}-\d{2}-\d{2}) at ((?:[01]?\d|2[0-3]):[0-5]\d(?: ?(?:am|pm))?|(?:0?[1-9]|1[0-2]) ?(?:am|pm))$/i.exec(q);
      // Keep the original provenance; explicit corrected local wall time is
      // represented by a separate override, not a changed source assertion.
      if(correction){draft.corrected={kind:cue.kind,date:correction[1],time:correction[2],zone};draft.sourceZone=zone;}
      else {
        const clock=/^(?:actually |change it to |make it |at )((?:[01]?\d|2[0-3]):[0-5]\d(?: ?(?:am|pm))?|(?:0?[1-9]|1[0-2]) ?(?:am|pm))$/i.exec(q);
        const current=cueInstant(draft.corrected??cue,draft.sourceZone);
        if(clock&&current){draft.corrected={kind:cue.kind,date:wall(current,zone).split(' at ')[0],time:clock[1],zone};draft.sourceZone=zone;}
        else return collect(previous,'Reply with the requested time zone, duration or reminder offset, or cancel.');
      }
    }
  }else{
    const action=parseEmailActionRequest(q);
    if(!action||action.kind&&action.kind!==cue.kind)return clarify('Use a specific Calendar proposal or relative interview reminder request for this email.');
    draft={mode:action.mode,cue,duration:action.duration??cue.duration,minutes:action.minutes};
  }
  const selected=draft.corrected??cue;
  if(!selected.date||!selected.time)return collect(draft,'The saved email has no usable absolute date and time. Verify it and state YYYY-MM-DD at HH:MM in your device time zone.');
  const at=cueInstant(selected,draft.sourceZone);
  if(!at)return collect(draft,'The email mentions '+cue.date+' at '+cue.time+(cue.zone?' '+cue.zone:'')+'. Which original time zone? Say “use my time zone”, UTC, an explicit offset or an IANA zone.');
  if(+at<=+now)return collect(draft,'The selected email date/time is past. Verify the original email and supply a future date and time.');
  if(draft.mode==='calendar'&&(!draft.duration||draft.duration>480))
    return collect({...draft,duration:undefined},'The email mentions '+wall(at,zone)+' in '+zone+'. How long should the event last? State minutes or hours.');
  if(draft.minutes===undefined||draft.minutes<0||draft.minutes>10080||draft.mode==='reminder'&&draft.minutes===0)
    return collect({...draft,minutes:undefined},'How many minutes before the event should I remind you? Reply for example “15 minutes before”.');
  const when=new Date(+at-draft.minutes*60000);
  if(+when-+now<5000)return clarify('The requested reminder is not in the future.');
  if(draft.mode==='calendar'){
    const local=wall(at,zone);
    const [date,clock]=local.split(' at '),[hour,minute]=clock.split(':').map(Number);
    if(+at-+now>366*86400000||+((resolveWallTime(date,hour,minute,zone))??new Date(NaN))!==+at)return clarify('The event time is ambiguous or outside the future scheduling window. State the exact event time.');
    return {kind:'single',command:{kind:'calendar',sourceBinding:bindingId,sourceTitle,eventRequest:'Schedule '+title+' '+local+' for '+draft.duration+' minutes remind me '+draft.minutes+' minutes before'}};
  }
  const local=wall(when,zone);
  if(Date.parse(resolveReminderTime(local,now,zone)??'')!==Math.floor(+when/60000)*60000)return clarify('Reminder time is ambiguous in this timezone.');
  return {kind:'single',command:{kind:'reminder',request:message,sourceBinding:bindingId,deviceAlarm:{title:'Check '+sourceTitle,when:local}}};
}
/** Use only the timestamp of the exact saved timed Calendar event. No title
 * or description may become executable grammar. */
export function planEventReference(message:string,event: {start:string;allDay:boolean;title?:string},zone:string,now:Date,binding?:string):RequestPlan{
  const q=message.trim().toLowerCase().replace(/[.!?]+$/,'');
  const match=/^remind me (\d{1,5}) (minutes?|mins?|hours?|hrs?) before (?:(?:that|this|the) (?:meeting|event|appointment|interview)|it|that|this one)$/.exec(q);
  if(!match||event.allDay)return clarify('Choose a timed Calendar event and an explicit reminder offset.');
  const minutes=Number(match[1])*(/^h/i.test(match[2])?60:1),start=Date.parse(event.start),at=new Date(start-minutes*60000);
  if(!Number.isFinite(start)||minutes<1||minutes>10080||+at-+now<5000||+at-+now>30*86400000)return clarify('The selected event reminder is outside the supported future window.');
  // Pass a fixed title and absolute local wall time through the existing approval parser.
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(at).map(p=>[p.type,p.value]));
  const when=parts.year+'-'+parts.month+'-'+parts.day+' at '+parts.hour+':'+parts.minute;
  if(Date.parse(resolveReminderTime(when,now,zone)??'')!==Math.floor(+at/60000)*60000)return clarify('The event time cannot be safely resolved in this timezone. State the exact reminder time.');
  return {kind:'single',command:{kind:'reminder',request:message,...(binding?{calendarSourceBinding:binding}:{}),deviceAlarm:{title:event.title?.replace(/[\p{Cc}\p{Cf}]/gu,' ').trim().slice(0,100)||'Calendar event',when}}};
}

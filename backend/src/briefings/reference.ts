import {calendarDayPattern,resolveCalendarDay} from '../integrations/calendar/date-time';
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
type TimingCue=EventCue|(Omit<EventCue,'kind'>&{kind:'reminder'});
export type EmailActionDraft={mode:'calendar'|'reminder';cue:TimingCue;sourceZone?:string;duration?:number;minutes?:number;corrected?:TimingCue};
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
export function parseEmailActionRequest(message:string){
  const q=contextualText(message);
  const relative=/^remind me (\d{1,5}) (minutes?|mins?|hours?|hrs?) before (?:(?:that|this|the) (interview|assessment|meeting|event|appointment)|(it|that|this one))$/i.exec(q);
  const timing=timedRequest.exec(q);
  if(timing&&correctedTime.test(timing[3]))return {mode:'calendar' as const,kind:timing[2]?.toLowerCase(),correction:timing[3],minutes:undefined,duration:undefined};
  const calendar=/^(?:schedule|add|create|book) (?:(?:that|this|the) (interview|assessment)|(it|that|this one))(?: (?:in|on) my calendar)?(?: for (\d{1,3}) (minutes?|mins?|hours?|hrs?))?(?:(?:,? and|,? then|,)? remind me (\d{1,5}) (minutes?|mins?|hours?|hrs?) before(?: (?:it|that|the event))?)?$/i.exec(q);
  const minutes=(n:string|undefined,unit:string|undefined)=>n===undefined?undefined:Number(n)*(/^h/i.test(unit??'')?60:1);
  if(relative)return {mode:'reminder' as const,kind:relative[3]?.toLowerCase(),minutes:minutes(relative[1],relative[2]),duration:undefined};
  if(calendar)return {mode:'calendar' as const,kind:calendar[1]?.toLowerCase(),minutes:minutes(calendar[5],calendar[6]),duration:minutes(calendar[3],calendar[4])};
  return null;
}
export function planEmailCue(message:string,cue:TimingCue,bindingId:string|undefined,sourceTitle:string,zone:string,now:Date,previous?:EmailActionDraft):RequestPlan{
  if(!bindingId&&cue.kind!=='reminder')return clarify('Verify the email source before scheduling.');
  const title=cue.kind==='reminder'?'Time block':cue.kind==='interview'?'Interview':'Assessment';
  const q=contextualText(message);
  let draft:EmailActionDraft;
  if(previous){
    if(previous.cue.kind!==cue.kind||previous.cue.date!==cue.date||previous.cue.time!==cue.time||previous.cue.zone!==cue.zone||previous.cue.duration!==cue.duration)return clarify('The original evidence changed. Select the email again.');
    draft={...previous,cue};
    if(/^(?:cancel|never mind|stop|forget it)$/i.test(q))return clarify('Interview action draft cancelled.');
    const timezone=/^(?:use (?:my|the device) time ?zone|(?:time ?zone(?: is)? |use )?(UTC|GMT|[A-Za-z_]+(?:\/[A-Za-z_+-]+)+|[+-]\d{2}:?\d{2}))$/i.exec(q);
    const duration=/^(?:for |make it |duration(?: is)? )?(\d{1,3}) (minutes?|mins?|hours?|hrs?)(?: long| duration)?$/i.exec(q);
    const offset=/^(?:remind me )?(\d{1,5}) (minutes?|mins?|hours?|hrs?) before$/i.exec(q);
    if(timezone){
      const candidate=timezone[1]??zone;
      draft.sourceZone=/^(?:UTC|GMT)$/i.test(candidate)?'UTC':candidate;
      if((draft.corrected??cue).date&&(draft.corrected??cue).time&&!cueInstant(draft.corrected??cue,draft.sourceZone))return collect(previous,'Specify the original time zone as UTC, an explicit offset, or an IANA zone such as Asia/Kolkata.');
    }else if(offset)draft.minutes=Number(offset[1])*(/^h/i.test(offset[2])?60:1);
    else if(duration&&draft.mode==='calendar'&&(draft.duration===undefined||/^(?:for |duration|make it )/i.test(q)))draft.duration=Number(duration[1])*(/^h/i.test(duration[2])?60:1);

    else{
      const change=correctedTime.exec(q);
      const dayMatch=dayOnly.exec(q);
      if(!change&&!dayMatch)return collect(previous,'Reply with the requested time zone, duration or reminder offset, or cancel.');
      const prior=draft.corrected??cue;
      const source=change?.[3]??(dayMatch?draft.sourceZone??prior.zone:undefined)??zone;
      const tz=/^(?:GMT|UTC)$/i.test(source)?'UTC':source;
      const day=change?.[1]??dayMatch?.[1];
      let date=prior.date;
      if(day){
        try{
          const offset=/^([+-])(\d\d):?(\d\d)$/.exec(tz);
          const clock=offset?new Date(+now+(offset[1]==='-'?-1:1)*(Number(offset[2])*60+Number(offset[3]))*60000):now;
          date=resolveCalendarDay(day,clock,offset?'UTC':tz)??undefined;
        }catch{return collect(previous,'Provide a valid time zone.');}
        if(!date)return collect(previous,'Specify a valid date.');
      }
      draft.corrected={kind:cue.kind,date,time:change?.[2]??prior.time,zone:tz};
      draft.sourceZone=tz;
      if(change?.[4]&&draft.mode==='calendar')draft.duration=Number(change[4])*(/^h/i.test(change[5])?60:1);
      if(change?.[6])draft.minutes=Number(change[6])*(/^h/i.test(change[7])?60:1);
    }
  }else{
    const action=parseEmailActionRequest(q);
    if(!action||action.kind&&action.kind!==cue.kind)return clarify('Use a specific Calendar proposal or relative interview reminder request for this email.');
    draft={mode:action.mode,cue,duration:action.duration??cue.duration,minutes:action.minutes};
    if(action.correction)return planEmailCue(action.correction,cue,bindingId,sourceTitle,zone,now,draft);
  }
  const selected=draft.corrected??cue;
  if(!selected.date||!selected.time)return collect(draft,selected.date?'Which exact time on '+selected.date+'? Include AM/PM or HH:MM.':selected.time?'Which date for '+selected.time+'?':'The saved email has no usable absolute date and time. Verify it and state YYYY-MM-DD at HH:MM in your device time zone.');
  const at=cueInstant(selected,draft.sourceZone);
  if(!at)return collect(draft,'The email mentions '+cue.date+' at '+cue.time+(cue.zone?' '+cue.zone:'')+'. Which original time zone? Say “use my time zone”, UTC, an explicit offset or an IANA zone.');
  if(+at<=+now)return collect(draft,'The selected email date/time is past. Verify the original email and supply a future date and time.');
  if(draft.mode==='calendar'&&(!draft.duration||draft.duration>480))
    return collect({...draft,duration:undefined},(bindingId?'The email mentions ':'The selected reminder is at ')+wall(at,zone)+' in '+zone+'. How long should the event last? State minutes or hours.');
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
  const q=contextualText(message).toLowerCase();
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

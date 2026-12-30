import { z } from 'zod';
import { resolveReminderTime } from '../agents/reminder-draft';
import { gmailResultContext } from '../agents/tool-context';
import type { GmailDigest } from '../integrations/gmail-digest/digest';
import type { RequestPlan } from '../agents/planner';
const savedReferenceSchema=z.strictObject({day:z.iso.date(),slot:z.string().regex(/^(?:legacy|[0-2]\d:[0-5]\d|manual-[0-9a-f-]{36})$/),index:z.number().int().min(0).max(49),kind:z.enum(['email','event']).optional()}).refine(r=>r.kind==='event'||r.index<10);
export const freshActionReference=z.strictObject({queryRunId:z.uuid(),kind:z.enum(['email','event']),index:z.number().int().min(0).max(9)});
export const briefingReferenceSchema=z.union([savedReferenceSchema,freshActionReference]);
export type BriefingReference=z.infer<typeof briefingReferenceSchema>;
const clarify=(content:string):RequestPlan=>({kind:'clarify',content:content+' Nothing was scheduled.'});
// Only a server-owned digest and same live binding may supply event cues.
// Subject, excerpt and caller data are never used as command text.
export function planBriefingReference(message:string,digest:GmailDigest,bindingId:string,index:number,zone:string,now:Date):RequestPlan{
  const cues=gmailResultContext({...digest,bindingId},{from:new Date(digest.from),to:new Date(digest.to)})?.events[index]??[];
  if(cues.length!==1)return clarify('Choose an unambiguous saved interview or assessment.');
  const cue=cues[0]!, title=cue.kind==='interview'?'Interview':'Assessment';
  // A subject is a display-only title field, never parsed as command grammar.
  const sourceTitle=digest.highlights[index]?.subject.replace(/[\p{Cc}\p{Cf}]/gu,' ').trim().slice(0,94)||title;
  if(!cue.date||!cue.time)return clarify('The saved email has no usable absolute date and time. Verify the email and tell me the exact date and time.');
  const at=resolveReminderTime(cue.date+' at '+cue.time,now,zone);
  if(!at)return clarify('Email date/time is ambiguous, past, or outside the supported upcoming window. Verify it and give an explicit time.');
  const q=message.toLowerCase().trim().replace(/[.!?]+$/,'');
  if(!q.includes(cue.kind))return clarify('The selected email type does not match the requested action.');
  const reminder=/^remind me (\d{1,5}) minutes? before (?:that|this|the) (?:interview|assessment)$/.exec(q);
  if(reminder){
    const minutes=Number(reminder[1]);
    const when=new Date(Date.parse(at)-minutes*60000);
    if(minutes<1||minutes>10080||+when-+now<5000)return clarify('The requested reminder is not in the future.');
    const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(when).map(p=>[p.type,p.value]));
    const wall=parts.year+'-'+parts.month+'-'+parts.day+' at '+parts.hour+':'+parts.minute;
    if(Date.parse(resolveReminderTime(wall,now,zone)??'')!==Math.floor(+when/60000)*60000)return clarify('Reminder time is ambiguous in this timezone.');
    return {kind:'single',command:{kind:'reminder',request:message,sourceBinding:bindingId,deviceAlarm:{title:'Check '+sourceTitle,when:wall}}};
  }
  if(/^(?:schedule|add|create|book) (?:that|this|the) (?:interview|assessment)(?: (?:in|on) my calendar)?$/.test(q))
    return {kind:'single',command:{kind:'calendar',sourceBinding:bindingId,sourceTitle,eventRequest:'Schedule '+title+' '+cue.date+' at '+cue.time+' for 30 minutes remind me 15 minutes before'}};
  return clarify('Use a specific Calendar proposal or relative interview reminder request.');
}

/** Use only the timestamp of the exact saved timed Calendar event. No title
 * or description may become executable grammar. */
export function planEventReference(message:string,event: {start:string;allDay:boolean;title?:string},zone:string,now:Date,binding?:string):RequestPlan{
  const q=message.trim().toLowerCase().replace(/[.!?]+$/,'');
  const match=/^remind me (\d{1,5}) (?:minutes?|mins?) before (?:that|this|the) (?:meeting|event|appointment|interview)$/.exec(q);
  if(!match||event.allDay)return clarify('Choose a timed Calendar event and an explicit reminder offset.');
  const minutes=Number(match[1]),start=Date.parse(event.start),at=new Date(start-minutes*60000);
  if(!Number.isFinite(start)||minutes<1||minutes>10080||+at-+now<5000||+at-+now>30*86400000)return clarify('The selected event reminder is outside the supported future window.');
  // Pass a fixed title and absolute local wall time through the existing approval parser.
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(at).map(p=>[p.type,p.value]));
  const when=parts.year+'-'+parts.month+'-'+parts.day+' at '+parts.hour+':'+parts.minute;
  if(Date.parse(resolveReminderTime(when,now,zone)??'')!==Math.floor(+at/60000)*60000)return clarify('The event time cannot be safely resolved in this timezone. State the exact reminder time.');
  return {kind:'single',command:{kind:'reminder',request:message,...(binding?{calendarSourceBinding:binding}:{}),deviceAlarm:{title:event.title?.replace(/[\p{Cc}\p{Cf}]/gu,' ').trim().slice(0,100)||'Calendar event',when}}};
}

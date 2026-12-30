import { z } from 'zod';
import type { Briefing } from './api';
import {readSelection,type BriefingSelection} from './briefing-context';
import {emptyCalls} from './missed-calls';

const kind=z.enum(['email','event','reminder','alarm','call']);
type Kind=z.infer<typeof kind>;
const kinds=kind.options;
const target=z.strictObject({kind,selector:z.enum(['selected','previous','matched','number','next','only']),index:z.number().int().min(0).max(99).optional()})
  .refine(x=>x.selector==='number'?x.index!==undefined:x.index===undefined);
export const semanticReply=z.discriminatedUnion('intent',[
  z.strictObject({intent:z.literal('detail'),target}),
  z.strictObject({intent:z.literal('list'),kind}),
  z.strictObject({intent:z.literal('callback'),target}),
  z.strictObject({intent:z.literal('calendar'),target}),
  z.strictObject({intent:z.literal('reminder'),target,minutes:z.number().int().min(1).max(10080)}),
  z.strictObject({intent:z.enum(['more_unread','deadlines','conflicts','priorities','other','clarify'])})
]);
export type SemanticReply=z.infer<typeof semanticReply>;
export const briefingAccess=z.strictObject({gmail:z.boolean(),calendar:z.boolean(),reminders:z.boolean(),jobs:z.boolean()});
export type BriefingAccess=z.infer<typeof briefingAccess>;
export const snapshotKey=(item:Briefing)=>({day:item.localDate,slot:item.slot??'legacy'});
export function authorizedSnapshot(item:Briefing,access:BriefingAccess,callsAllowed:boolean):Briefing{
  return {...item,
    ...(!access.gmail?{sourceStatus:item.sourceStatus==='not_requested'?'not_requested' as const:'unavailable' as const,emails:[],gmailDigest:null,incrementalReview:null}:{}),
    ...(!access.calendar?{calendarStatus:item.calendarStatus==='not_requested'?'not_requested' as const:'unavailable' as const,events:[]}:{}),
    ...(!access.reminders?{reminderStatus:item.reminderStatus==='not_requested'?'not_requested' as const:'unavailable' as const,reminders:[]}:{}),
    ...(!access.jobs?{jobsStatus:item.jobsStatus==='not_requested'?'not_requested' as const:'unavailable' as const,jobs:[]}:{}),
    ...(item.local?{local:{...item.local,...(!callsAllowed?{calls:emptyCalls('denied')}:{}),
      ...(!access.reminders?{alarmStatus:'unavailable' as const,alarms:[]}:{} )}}:{})
  };
}
const rows=(item:Briefing,kind:Kind)=>{
  switch(kind){
    case 'email':return (item.gmailDigest?.highlights??item.emails).map(h=>({label:h.subject,at:NaN}));
    case 'event':return item.events.map(e=>({label:e.title,at:e.allDay?NaN:Date.parse(e.start)}));
    case 'reminder':return (item.reminders??[]).map(r=>({label:'Buddy reminder',at:Date.parse(r.at)}));
    case 'alarm':return (item.local?.alarms??[]).map(a=>({label:a.label,at:a.at}));
    case 'call':return (item.local?.calls.groups??[]).map(c=>({label:c.name+' '+(c.number??''),at:c.lastAt}));
  }
};
const words=(s:string)=>s.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu)??[];
const stop=new Set('the a an my me i you it him her them this that those these please could would can should what which who where when how is was were are about for from to on at in of again read show tell more give schedule calendar add create book arrange call phone ring back remind reminder alarm minutes minute hours hour before after next first second third fourth fifth sixth seventh eighth ninth tenth email emails event events meeting meetings appointment appointments missed caller callers person'.split(' '));
export type SelectionHistory=Partial<Record<Kind,number>>;
/** Match labels entirely on-device. Only ordinal descriptors, never labels,
 * phone numbers, times, IDs, email snippets or event text cross the AI boundary. */
export function semanticContext(item:Briefing,question:string,selected?:BriefingSelection,history:SelectionHistory={},queryContext?:{conversationId:string;email?:string;event?:string}){
  const query=new Set(words(question).filter(x=>x.length>=3&&!stop.has(x)));
  const sources=kinds.flatMap(kind=>{
    const entries=rows(item,kind).slice(0,100);
    if(!entries.length)return [];
    const scores=entries.map(r=>words(r.label).filter(w=>query.has(w)).length);
    const best=Math.max(0,...scores);
    const matches=best?scores.flatMap((s,index)=>s===best?[index]:[]):[];
    const previous=history[kind];
    return [{kind,count:entries.length,matches,...(previous!==undefined&&previous<entries.length?{previous}:{})}];
  });
  return {snapshot:snapshotKey(item),question,consent:true as const,sources,...(queryContext?{queryContext}:{}),
    ...(selected&&sources.some(s=>s.kind===selected.kind&&selected.index<s.count)?{selected}:{})};
}
export type SemanticContext=ReturnType<typeof semanticContext>;
const ambiguous='Which item do you mean? Say its source and number or a distinguishing name. Nothing was scheduled or called.';
const clarification={kind:'reply' as const,text:ambiguous};
export type ResolvedFollowup={kind:'reply';text:string;selection?:BriefingSelection;focus?:Kind}|{kind:'command';text:string;selection?:BriefingSelection}|{kind:'other'};
/** Convert the model's closed meaning to local reads or the already validated
 * command grammar. This function cannot execute an action or select an unseen ID. */
export function resolveBriefingMeaning(item:Briefing,input:SemanticContext,result:SemanticReply,now=Date.now()):ResolvedFollowup{
  if(result.intent==='other')return {kind:'other'};
  if(result.intent==='clarify')return clarification;
  if(result.intent==='more_unread')return {kind:'command',text:'What other unread emails do I have'};
  if(result.intent==='deadlines')return {kind:'command',text:'What are my deadlines'};
  if(result.intent==='conflicts')return {kind:'command',text:'Show conflicts'};
  if(result.intent==='priorities')return {kind:'command',text:'What needs my attention'};
  if(result.intent==='list'){
    const entries=rows(item,result.kind);
    return {kind:'reply',focus:result.kind,text:entries.length?entries.slice(0,10).map((_,index)=>(index+1)+'. '+readSelection(item,{kind:result.kind,index}).text).join('. ')+(entries.length>10?' More items remain in the saved briefing.':''):'No items returned for that source; it may be unavailable.'};
  }
  if(!('target' in result))return clarification;
  const t=result.target, source=input.sources.find(s=>s.kind===t.kind);
  if(!source)return clarification;
  let index:number|undefined;
  switch(t.selector){
    case 'matched':if(source.matches.length===1)index=source.matches[0];break;
    case 'number':index=t.index;break;
    case 'only':if(source.count===1)index=0;break;
    case 'selected':if(input.selected?.kind===t.kind)index=input.selected.index;break;
    case 'previous':index=source.previous;break;
    case 'next':index=rows(item,t.kind).map((r,i)=>({...r,i})).filter(r=>r.at>=now).sort((a,b)=>a.at-b.at)[0]?.i;break;
  }
  if(index===undefined||index<0||index>=source.count)return clarification;
  // If a name/topic matches several candidates, the model cannot bypass that
  // ambiguity by choosing a previous or "only" target.
  if(t.selector==='matched'&&source.matches.length!==1)return clarification;
  const selection:BriefingSelection={kind:t.kind,index};
  if(result.intent==='detail')return {kind:'reply',...readSelection(item,selection)};
  if(result.intent==='callback'&&t.kind==='call')return {kind:'command',text:'Call that person back',selection};
  if(result.intent==='reminder'&&t.kind==='event')return {kind:'command',text:'Remind me '+result.minutes+' minutes before that event',selection};
  if((result.intent==='calendar'||result.intent==='reminder')&&t.kind==='email'){
    const cues=item.gmailDigest?.highlights[index]?.actions?.filter(a=>a.kind==='interview'||a.kind==='assessment')??[];
    if(cues.length!==1)return clarification;
    const topic=cues[0]!.kind;
    return {kind:'command',text:result.intent==='calendar'?'Schedule that '+topic+' in my Calendar':'Remind me '+result.minutes+' minutes before that '+topic,selection};
  }
  return clarification;
}

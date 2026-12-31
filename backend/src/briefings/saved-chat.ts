import type { Transaction } from '../db/client';
import { BriefingRepository } from './repository';
import { parseEmailActionRequest, planEmailCue, planBriefingReference, planEventReference, type EmailActionDraft, emailSlot } from './reference';
import type { RequestPlan } from '../agents/planner';

type Focus='email'|'event'|'reminder';
// A pointer, never a second cache of messages or attendee information.
export type SavedChat={
  kind:'saved-briefing'; fresh?:never;day:string;slot:string;revision:string;generated:number;gmail?:string;calendar?:string;
  focus?:Focus;selected?:number;offset?:number;pages?:Partial<Record<Focus,number>>;
  pending?:{draft:EmailActionDraft;grant:string;zone:string};
};
export async function currentSnapshot(tx:Transaction,user:string,view:SavedChat){
  const row=await new BriefingRepository().sessionSnapshot(user,view,tx);
  if(!row||row.revision!==view.revision||+row.snapshot.generatedAt!==view.generated)return null;
  if(view.gmail&&(!row.access.gmail||view.gmail!==row.binding)||view.calendar&&(!row.access.calendar||view.calendar!==row.calendarBinding))return null;
  if(view.focus&&!row.access[view.focus==='email'?'gmail':view.focus==='event'?'calendar':'reminders'])return null;
  return row;
}
const numbers=['first','second','third','fourth','fifth','sixth','seventh','eighth','ninth','tenth'];
const clean=(s:string)=>s.replace(/[\p{Cc}\p{Cf}]/gu,' ').trim().slice(0,160);
const kind=(s:string):Focus=>/email|message/.test(s)?'email':/reminder/.test(s)?'reminder':'event';
const clarify=(content:string,saved?:SavedChat):RequestPlan=>({kind:'clarify',content,saved});
export async function savedFollowup(tx:Transaction,user:string,view:SavedChat,text:string,now:Date,deviceZone?:string,grant?:string):Promise<RequestPlan|null>{
  if(text.length>350||/[\p{Cc}\p{Cf}]/u.test(text))return null;
  const q=text.trim().toLowerCase().replace(/[.!?]+$/,'').replace(/^(?:please |could you |can you )/,'');
  const target=q.replace(/^(?:read|show|repeat|open|when is|what about|tell me (?:more )?about) (?:me )?/,'').replace(/ (?:in|from) (?:my |the )?(?:saved )?briefing$/,'');
  const list=/^(?:(?:the |my |more |next )?)(emails|messages|events|appointments|meetings|reminders)$/.exec(target);
  const next=/^(?:next page|more results|continue|(?:more|next) (?:emails|messages|events|appointments|meetings|reminders))$/.test(target);
  const named=/^(?:the |that |this )?(.{1,90}?) (email|message|event|meeting|appointment|reminder)$/.exec(target);
  const single=/^(?:the |that |this )?(email|message|event|meeting|appointment|reminder)$/.exec(target);
  const pronoun=/^(?:that|it|this|that one|this one|the same one|again)$/.test(target);
  const selector=(named?.[1]??target).replace(/^the /,'').replace(/ one$/,'');
  const ordinal=numbers.includes(selector)?numbers.indexOf(selector):/^(?:10|[1-9])$/.test(selector)?Number(selector)-1:undefined;
  const slot=view.pending&&emailSlot(text);
  const actionText=view.focus==='reminder'?text.replace(/\b(?:that|this|the) reminder\b/i,'it'):text;
  const action=parseEmailActionRequest(actionText);
  if(!action&&!slot&&!next&&!list&&!pronoun&&!single&&ordinal===undefined&&(!named||! /^(?:read|show|repeat|open|when is|what about|tell me|the )/.test(q)))return null;
  if(!slot&&!action&&!list&&!single&&!next&&!pronoun&&ordinal===undefined&&named&&/^(?:my |new |latest |unread |recent |all |next |today|tomorrow)/.test(selector))return null;
  const focus=action||slot?view.focus:list?kind(list[1]):single?kind(single[1]):named?kind(named[2]):view.focus;
  const pages={...view.pages};
  if(view.focus)pages[view.focus]=view.offset??0;
  const base={...view,pages,pending:undefined,selected:undefined,focus,offset:focus?pages[focus]??0:0};
  if(!focus)return clarify('Which saved email, event or reminder? Specify the source and number.',base);
  const row=await currentSnapshot(tx,user,base);
  if(!row)return clarify('This saved source changed or is no longer authorized. Request a new briefing.');
  const {snapshot:s}=row;
  const items=focus==='email'?(s.gmailDigest?.highlights??s.emails).map(e=>clean(e.subject)):
    focus==='event'?s.events.map(e=>clean(e.title)+' — '+e.start):(s.reminders??[]).map(r=>'Buddy reminder — '+r.at);
  if(next||list){
    const offset=next?base.offset+10:0;
    const page=items.slice(offset,offset+10);
    return page.length?clarify(page.map((item,i)=>(i+1)+'. '+item).join('\n')+(items.length>offset+10?'\nSay next page.':''),{...base,offset}):
      clarify('No more saved '+focus+'s in this briefing. Request a fresh query for other results.',base);
  }
  const words:string[]=selector.match(/[\p{L}\p{N}]+/gu)??[];
  const matches=items.map((value,i)=>({title:new Set(value.toLowerCase().split(' — ')[0].match(/[\p{L}\p{N}]+/gu)??[]),i}))
    .filter(x=>words.length&&words.every(w=>x.title.has(w)));
  const index=ordinal!==undefined?base.offset+ordinal:named&&!single&&!action?(matches.length===1?matches[0].i:undefined):
    (focus===view.focus?view.selected:undefined)??(items.length===1?0:undefined);
  if(index===undefined||!items[index])return clarify('No unique saved '+focus+'. Choose a number from the list.',base);
  const selected={...base,selected:index};
  if(!action&&!slot){
    const excerpt=focus==='email'?s.gmailDigest?.highlights[index]?.excerpt:null;
    return clarify('Saved '+focus+': '+items[index]+(excerpt?' — '+clean(excerpt):''),selected);
  }
  const zone=deviceZone??row.timezone;
  if(!grant||+now-view.generated>=1800000||view.generated>+now||slot&&(view.pending?.zone!==zone||view.pending.grant!==grant))
    return clarify('Check Actions permission and select a fresh briefing. Nothing was scheduled.');
  const source=focus==='reminder'?s.reminders?.[index]:undefined;
  if(source&&(!Number.isFinite(Date.parse(source.at))||Date.parse(source.at)<=+now||action?.kind))
    return clarify('Select a pending reminder and state a matching request.');
  const plan=source?planEmailCue(actionText,{kind:'reminder',date:source.at.slice(0,10),time:source.at.slice(11,16),zone:'UTC'},undefined,'Time block',zone,now,slot?view.pending?.draft:undefined):
    focus==='email'&&s.gmailDigest&&s.gmailBindingId===row.binding&&row.binding?
    planBriefingReference(text,s.gmailDigest,row.binding,index,zone,now,slot?view.pending?.draft:undefined):
    focus==='event'&&row.calendarBinding?planEventReference(text,s.events[index],zone,now,row.calendarBinding):null;
  if(plan?.kind==='single'&&(plan.command.kind==='reminder'||plan.command.kind==='calendar'))
    return {...plan,command:{...plan.command,...(source?{sourceBinding:undefined,reminderSource:source}:{}),sourceRevision:view.revision}};
  if(plan?.kind==='clarify')return clarify(plan.content,{...selected,pending:plan.emailDraft?{draft:plan.emailDraft,grant,zone}:undefined});
  return clarify('Choose a timed event or a supported interview or assessment email. Nothing was scheduled.',selected);
}

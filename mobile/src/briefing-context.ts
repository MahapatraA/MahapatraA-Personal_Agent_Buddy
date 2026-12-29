import type { Briefing } from './api';
import type { MissedCallGroup } from './missed-calls';
const clean=(s:string)=>s.replace(/[\p{Cc}\p{Cf}]/gu,' ').trim().slice(0,180);
export type BriefingSelection = {kind:'call';index:number}|{kind:'email';index:number}|{kind:'event';index:number};
export function upcomingEvents(item:Briefing,now=Date.now()){
  return [...new Map(item.events.filter(e=>!e.allDay&&Date.parse(e.start)>=now).map(e=>[e.id,e])).values()].sort((a,b)=>Date.parse(a.start)-Date.parse(b.start));
}
export function conflictCount(item:Briefing){
  const events=[...new Map(item.events.filter(e=>!e.allDay).map(e=>[e.id,e])).values()];
  let count=0;
  for(let i=0;i<events.length;i++)for(let j=i+1;j<events.length;j++)if(Date.parse(events[i]!.start)<Date.parse(events[j]!.end)&&Date.parse(events[j]!.start)<Date.parse(events[i]!.end))count++;
  return count;
}
export function callText(group:MissedCallGroup){
  return clean(group.name)+(group.number&&group.name!==group.number?' ('+group.number+')':'')+': '+group.count+' missed, '+group.newCount+' not previously summarized, last at '+new Date(group.lastAt).toLocaleString();
}
export function localSourceNarration(item:Briefing){
  const out:string[]=[];
  const conflicts=conflictCount(item);
  if(conflicts)out.push(conflicts+' overlapping timed Calendar event pairs. Check your schedule.');
  if(item.reminderStatus==='available')out.push(item.reminders?.length?'Pending Buddy reminders: '+item.reminders.slice(0,5).map(x=>new Date(x.at).toLocaleString()).join('; ')+'.':'No upcoming Buddy reminders returned.');
  else if(item.reminderStatus==='unavailable')out.push('Buddy reminders unavailable.');
  if(item.local?.alarmStatus==='available'){
    const seen=new Set<string>();
    const alarms=item.local.alarms.filter(a=>{const k=a.eventId+':'+a.at;if(seen.has(k))return false;seen.add(k);return true;}).sort((a,b)=>a.at-b.at);
    out.push(alarms.length?'Device alarms: '+alarms.slice(0,5).map(a=>clean(a.label)+' at '+new Date(a.at).toLocaleString()).join('; ')+'.':'No pending device alarms.');
  } else if(item.local?.alarmStatus==='unavailable')out.push('Device alarms unavailable.');
  const calls=item.local?.calls;
  if(calls?.status==='available')out.push(calls.groups.length?'Missed calls in the last 24 hours: '+calls.groups.slice(0,5).map(callText).join('. ')+'.':'No missed calls returned in the last 24 hours.',...(calls.truncated||calls.groups.length>5?['More call history may be available. Ask for missed calls or a numbered caller.']:[]));
  else if(calls?.status==='unavailable'||calls?.status==='denied')out.push('Missed-call history unavailable or permission denied.');
  if(item.incrementalReview)out.push(item.incrementalReview.newReviewed+' newly reviewed unread messages, '+item.incrementalReview.previouslyReviewed+' previously reviewed in this batch.'+(item.incrementalReview.sweepComplete?'':' More unread messages may remain.'));
  return out.join(' ');
}
export function contextualRead(item:Briefing,question:string,now=Date.now()):{text:string;selection?:BriefingSelection}|null{
  const q=question.toLowerCase().trim().replace(/[?.!]+$/,'');
  if(/^(?:who called me(?: while i was sleeping)?|(?:what|show me) (?:my )?missed calls|missed calls)$/.test(q)){
    const calls=item.local?.calls;
    if(calls?.status!=='available')return {text:'Missed-call history was not available in this briefing.'};
    const groups=calls.groups;
    return {text:(groups.length?groups.map(callText).join('. '):'No missed calls returned')+'. This covers the last 24 hours, not a detected sleep interval.'+(calls.truncated?' History is partial.':''),...(groups.length===1?{selection:{kind:'call',index:0} as const}:{})};
  }
  if(/^(?:what is|what's|when is|when's) my next (?:meeting|event|appointment)$/.test(q)){
    const event=upcomingEvents(item,now)[0];
    return {text:event?clean(event.title)+' starts at '+new Date(event.start).toLocaleString()+'.':'No next timed event in this saved briefing. Calendar may contain more.',...(event?{selection:{kind:'event',index:item.events.findIndex(e=>e.id===event.id)} as const}:{})};
  }
  const n=/^(?:read|tell me (?:more )?about|show) (?:the )?(first|second|third|fourth|fifth|[1-9]|10) (?:email|missed call|caller)$/.exec(q);
  if(n){
    const index=/^\d/.test(n[1]!)?Number(n[1])-1:['first','second','third','fourth','fifth'].indexOf(n[1]!);
    if(/(?:caller|missed call)$/.test(q)){
      const call=item.local?.calls.groups[index];
      return call?{text:callText(call),selection:{kind:'call',index}}:{text:'No such missed caller in this snapshot.'};
    }
    const email=item.gmailDigest?.highlights[index];
    return email?{text:clean(email.subject)+'. '+clean(email.excerpt)+'. Saved highlight, verify original email.',selection:{kind:'email',index}}:{text:'No such saved email highlight.'};
  }
  if(/^(?:tell me (?:more )?about|read) (?:the |that )?interview email$/.test(q)){
    const matches=item.gmailDigest?.highlights.map((h,index)=>({h,index})).filter(({h})=>h.actions?.some(a=>a.kind==='interview')||/\binterview\b/i.test(h.subject))??[];
    if(matches.length===1){const {h,index}=matches[0]!;return {text:clean(h.subject)+'. '+clean(h.excerpt)+'. Verify the original email.',selection:{kind:'email',index}};}
    return {text:matches.length?'Several interview highlights match. Say which numbered email.':'No interview highlight in this saved snapshot. Other messages may match.'};
  }
  return null;
}

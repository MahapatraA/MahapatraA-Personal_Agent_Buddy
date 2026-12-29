import type { Briefing } from './api';
import type { MissedCallGroup } from './missed-calls';
const clean=(s:string)=>s.replace(/[\p{Cc}\p{Cf}]/gu,' ').trim().slice(0,180);
export type BriefingSelection = {kind:'call';index:number}|{kind:'email';index:number}|{kind:'event';index:number}|{kind:'reminder';index:number}|{kind:'alarm';index:number};
export function upcomingEvents(item:Briefing,now=Date.now()){
  return [...new Map(item.events.filter(e=>!e.allDay&&Date.parse(e.start)>=now).map(e=>[e.id,e])).values()].sort((a,b)=>Date.parse(a.start)-Date.parse(b.start));
}
export function conflictPairs(item:Briefing){
  const events=[...new Map(item.events.filter(e=>!e.allDay).map(e=>[e.id,e])).values()];
  const pairs: [Briefing['events'][number],Briefing['events'][number]][]=[];
  for(let i=0;i<events.length;i++)for(let j=i+1;j<events.length;j++)if(Date.parse(events[i]!.start)<Date.parse(events[j]!.end)&&Date.parse(events[j]!.start)<Date.parse(events[i]!.end))pairs.push([events[i]!,events[j]!]);
  return pairs;
}
export const conflictCount=(item:Briefing)=>conflictPairs(item).length;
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
export function contextualRead(item:Briefing,question:string,now=Date.now(),previous?:BriefingSelection):{text:string;selection?:BriefingSelection}|null{
  const q=question.toLowerCase().trim().replace(/[?.!]+$/,'');
  if(/^(?:what (?:is|should i) (?:prioritize|do) first|what needs my attention|show (?:my )?priorities|what is urgent)$/.test(q)){
    const entries=priorityTimeline(item,now);
    return {text:entries.length?entries.slice(0,8).map(x=>x.title+' ('+x.sources.join(', ')+')').join('. ')+'. Check original sources for exact obligations.':'No prioritized items in this saved briefing.'};
  }
  const detail=(choice:BriefingSelection):{text:string;selection?:BriefingSelection}=>{
    const i=choice.index;
    if(choice.kind==='email'){
      const h=item.gmailDigest?.highlights[i],header=item.emails?.[i];
      return h?{text:clean(h.subject)+'. '+clean(h.excerpt)+'. '+(h.actions??[]).map(a=>a.kind+(a.timing?' mentioned '+clean(a.timing):'')).join('; ')+'. Verify the original email.',selection:choice}:header?{text:clean(header.subject)+' from '+clean(header.from)+'. Saved header only.',selection:choice}:{text:'No such saved email.'};
    }
    if(choice.kind==='call'){
      const g=item.local?.calls.groups[i]; return g?{text:callText(g),selection:choice}:{text:'No such missed caller.'};
    }
    if(choice.kind==='event'){
      const e=item.events[i];return e?{text:clean(e.title)+', '+(e.allDay?'all day '+e.start+' through '+e.end+' (exclusive end)':new Date(e.start).toLocaleString()+' until '+new Date(e.end).toLocaleString()),selection:choice}:{text:'No such saved event.'};
    }
    const a=choice.kind==='reminder'?item.reminders?.[i]:item.local?.alarms[i];
    return a?{text:(choice.kind==='alarm'&&'label' in a?clean(String(a.label)):'Buddy reminder')+' at '+new Date(a.at).toLocaleString(),selection:choice}:{text:'No such pending item in this briefing.'};
  };
  if(previous&&/^(?:tell me more(?: about (?:it|that|them|this))?|read (?:it|that|this) again|when is (?:that|it)|when was (?:that|it)|what time is (?:that|it)|who was (?:that|it))$/.test(q))return detail(previous);
  if(/^(?:what(?: is|'s) (?:my )?(?:next|upcoming) (?:reminder|alarm)|(?:show|read|list) (?:my )?(?:pending |upcoming )?(?:reminders|alarms))$/.test(q)){
    const kind=q.includes('alarm')?'alarm':'reminder';
    const rows=kind==='alarm'?item.local?.alarms:item.reminders;
    if(!rows?.length)return {text:'No '+kind+' returned in this briefing; the source may be unavailable.'};
    const sorted=rows.map((a,index)=>({a,index})).filter(x=>new Date(x.a.at).getTime()>=now).sort((a,b)=>new Date(a.a.at).getTime()-new Date(b.a.at).getTime());
    return sorted.length?(q.includes('next')?detail({kind,index:sorted[0]!.index}):{text:sorted.slice(0,10).map(x=>detail({kind,index:x.index}).text).join('. ') }):{text:'No future '+kind+' in this snapshot.'};
  }
  if(/^(?:are there any|show|tell me about|what are my) (?:schedule |calendar )?conflicts$/.test(q)){
    const pairs=conflictPairs(item);return {text:pairs.length?pairs.slice(0,10).map(([a,b])=>clean(a.title)+' overlaps '+clean(b.title)).join('. ')+'. '+(item.calendarTruncated?'Calendar coverage is partial.':''):'No timed overlap among saved Calendar events. Other events may exist.'};
  }
  if(/^(?:what are my|show|list|tell me about) (?:upcoming |possible )?deadlines$/.test(q)){
    const due=(item.gmailDigest?.highlights??[]).flatMap(h=>(h.actions??[]).filter(a=>a.kind==='deadline'||a.timing&&/^(?:by|before|due|deadline|within)/i.test(a.timing)).map(a=>clean(h.subject)+': '+clean(a.timing??'deadline mentioned, exact time not stated')));
    return {text:due.length?due.join('. ')+'. Verify the original emails; times are not inferred.':'No deadline cue in these saved highlights. This does not mean no deadlines exist.'};
  }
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
  const n=/^(?:read|tell me (?:more )?about|show) (?:the )?(first|second|third|fourth|fifth|[1-9]|10) (?:email|missed call|caller|event|meeting|reminder|alarm)$/.exec(q);
  if(n){
    const index=/^\d/.test(n[1]!)?Number(n[1])-1:['first','second','third','fourth','fifth'].indexOf(n[1]!);
    const kind=/(?:caller|missed call)$/.test(q)?'call':/(?:event|meeting)$/.test(q)?'event':/reminder$/.test(q)?'reminder':/alarm$/.test(q)?'alarm':'email';
    return detail({kind,index});
  }
  if(/^(?:tell me (?:more )?about|read) (?:the |that )?interview email$/.test(q)){
    const matches=item.gmailDigest?.highlights.map((h,index)=>({h,index})).filter(({h})=>h.actions?.some(a=>a.kind==='interview')||/\binterview\b/i.test(h.subject))??[];
    if(matches.length===1){const {h,index}=matches[0]!;return {text:clean(h.subject)+'. '+clean(h.excerpt)+'. Verify the original email.',selection:{kind:'email',index}};}
    return {text:matches.length?'Several interview highlights match. Say which numbered email.':'No interview highlight in this saved snapshot. Other messages may match.'};
  }
  return null;
}

export function priorityTimeline(item:Briefing,now=Date.now()){
  type Entry={key:string;title:string;at:number;rank:number;sources:string[]};
  const entries=new Map<string,Entry>();
  const normalized=(s:string)=>s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
  const add=(title:string,at:number,rank:number,source:string,key?:string)=>{
    if(!Number.isFinite(at))return;
    const k=key??normalized(title)+':'+at; const existing=entries.get(k);
    if(existing){existing.sources=[...new Set([...existing.sources,source])];existing.rank=Math.min(rank,existing.rank);}
    else entries.set(k,{key:k,title:clean(title),at,rank,sources:[source]});
  };
  const events=item.events??[];
  for(const e of events)if(!e.allDay&&Date.parse(e.end)>=now)add(e.title||'Calendar event',Date.parse(e.start),Date.parse(e.start)-now<=3600000?0:2,'Calendar');
  for(const a of item.local?.alarms??[]){
    if(a.at<now)continue;
    const linked=events.find(e=>e.id===a.eventId);
    // Alarm is a reminder for the event, not a second event at the alarm time.
    if(linked){const k=normalized(linked.title||'Calendar event')+':'+Date.parse(linked.start);const prior=entries.get(k);if(prior){prior.sources=[...new Set([...prior.sources,'device alarm at '+new Date(a.at).toLocaleString()])];prior.rank=Math.min(prior.rank,a.at-now<=3600000?0:2);continue;}}
    add(a.label,a.at,a.at-now<=3600000?0:2,'device alarm');
  }
  for(const r of item.reminders??[])if(Date.parse(r.at)>=now)add('Buddy reminder',Date.parse(r.at),Date.parse(r.at)-now<=3600000?0:2,'Buddy reminder','reminder:'+r.id);
  for(const [i,c] of (item.local?.calls.groups??[]).entries())if(c.newCount)add(c.name,c.lastAt,c.count>1?1:3,'missed call ('+c.count+')','call:'+i);
  // Link only unambiguous possible relationships with explicit matching local
  // date/time and a distinguishing title token; never conflate generic interviews.
  const generic=new Set(['interview','assessment','meeting','event','appointment','invitation','scheduled','schedule','your','with','the','for','and','round','at','on','please','confirm','online','coding','test','reminder','deadline','due']);
  for(const [i,h] of (item.gmailDigest?.highlights??[]).entries())if(h.actionCue){
    const timing=h.actions?.find(a=>a.timing)?.timing;
    if(!timing)continue;
    const match=/^on (\d{4}-\d{2}-\d{2})(?: at)? (\d{1,2})(?::([0-5]\d))?\s*(am|pm)?$/i.exec(timing);
    const words=new Set(normalized(h.subject).split(' ').filter(w=>w.length>=3&&!generic.has(w)));
    const candidates=match?events.filter(e=>{
      const event=/^(\d{4}-\d{2}-\d{2})T(\d{2}):([0-5]\d)/.exec(e.start);
      const hour=Number(match[2]),period=match[4]?.toLowerCase();
      const h24=period?hour%12+(period==='pm'?12:0):hour;
      return !e.allDay&&event?.[1]===match[1]&&Number(event[2])===h24&&Number(event[3])===Number(match[3]??'0')&&
        normalized(e.title).split(' ').some(w=>words.has(w))&&
        h.actions?.some(a=>a.kind==='interview'&&/\binterview\b/i.test(e.title)||a.kind==='assessment'&&/\bassessment\b/i.test(e.title));
    }):[];
    const event=candidates.length===1?candidates[0]:undefined;
    const existing=event?entries.get(normalized(event.title||'Calendar event')+':'+Date.parse(event.start)):undefined;
    if(existing){existing.sources=[...new Set([...existing.sources,'possibly related email: '+clean(h.subject)+' (verify)'])];existing.rank=Math.min(1,existing.rank);}
    else add(h.subject+' — '+timing,now,1,'email (unverified timing)','email:'+i);
  }
  return [...entries.values()].sort((a,b)=>a.rank-b.rank||a.at-b.at||a.key.localeCompare(b.key));
}

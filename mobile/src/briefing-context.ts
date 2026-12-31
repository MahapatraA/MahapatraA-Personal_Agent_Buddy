import { entityMatch } from './briefing-entity-match';
import type { Briefing } from './api';
import { literalTiming, deadlineCue, calendarDeadline, localDay } from './briefing-timing';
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
/** Date-only overlaps are informational; they are not proof of a timed
 * scheduling conflict. Calendar's all-day end is exclusive. */
export function allDayOverlaps(item:Briefing){
  const events=[...new Map(item.events.map(e=>[e.id,e])).values()];
  const dayRange=(e:Briefing['events'][number])=>e.allDay?[e.start,e.end]:
    [localDay(Date.parse(e.start)),localDay(Date.parse(e.end)-1)];
  const pairs:[Briefing['events'][number],Briefing['events'][number]][]=[];
  for(let i=0;i<events.length;i++)for(let j=i+1;j<events.length;j++){
    const a=events[i]!,b=events[j]!;
    if(!a.allDay&&!b.allDay)continue;
    const [as,ae]=dayRange(a),[bs,be]=dayRange(b);
    if(as&&ae&&bs&&be&&(a.allDay?bs<ae:bs<=ae)&&(b.allDay?as<be:as<=be))pairs.push([a,b]);
  }
  return pairs;
}
export function possibleEmailConflicts(item:Briefing){
  const pairs:{subject:string;event:string;timing:string}[]=[];
  for(const h of item.gmailDigest?.highlights??[]){
    for(const a of h.actions??[]){
      if(!a.timing||!['interview','assessment'].includes(a.kind)||deadlineCue(a.kind,a.timing))continue;
      const time=literalTiming(a.timing);if(!time?.clock)continue;
      for(const e of item.events){
        if(e.allDay)continue;
        const start=Date.parse(e.start),end=Date.parse(e.end);
        const instant=time.at??Date.parse(time.day+'T'+time.clock+':00');
        if(!Number.isFinite(instant)||instant<start||instant>=end)continue;
        // The same named event at the exact start may be the same obligation,
        // not a conflict; provenance is retained separately in the timeline.
        const words=(s:string)=>s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w=>w.length>2&&!['interview','assessment','invitation','meeting','scheduled','round','the','for','with'].includes(w));
        if(instant===start&&words(h.subject).some(w=>words(e.title).includes(w)))continue;
        pairs.push({subject:clean(h.subject),event:clean(e.title),timing:clean(a.timing)});
      }
    }
  }
  return pairs;
}
export const conflictCount=(item:Briefing)=>conflictPairs(item).length;
export function callText(group:MissedCallGroup){
  return clean(group.name)+(group.number&&group.name!==group.number?' ('+group.number+')':'')+': '+group.count+' missed, '+group.newCount+' not previously summarized, last at '+new Date(group.lastAt).toLocaleString()+(group.records&&group.records.length>1?'; times '+group.records.slice().sort((a,b)=>a.at-b.at).slice(0,5).map(r=>new Date(r.at).toLocaleTimeString()).join(', ')+(group.records.length>5?', more times recorded':''):'');
}
/** Explicit user-stated local clock range; never pretend to detect sleep.
 * Pick the most recent completed interval and report exact coverage. */
export function missedCallsInRange(item:Briefing,question:string,now=Date.now()){
  const m=/^(?:(?:who called me|missed calls|show (?:my )?missed calls) )?between (\d{1,2})(?::([0-5]\d))?\s*(am|pm)? and (\d{1,2})(?::([0-5]\d))?\s*(am|pm)?[?.!]?$/i.exec(question.trim());
  if(!m)return null;
  const calls=item.local?.calls;
  if(calls?.status!=='available'||!calls.window)return 'No authorized time-range call history in this briefing.';
  const clock=(h:string,m:string|undefined,p:string|undefined)=>{
    const n=Number(h);if(p?n<1||n>12:n>23||m===undefined)return null;
    return (p?n%12+(p.toLowerCase()==='pm'?12:0):n)*60+Number(m??'0');
  };
  const start=clock(m[1]!,m[2],m[3]),end=clock(m[4]!,m[5],m[6]);
  if(start===null||end===null||start===end)return 'State two distinct clock times, such as between 2 AM and 8 AM.';
  const bound=(minutes:number,days:number)=>{
    const d=new Date(Math.min(now,calls.window!.to));d.setDate(d.getDate()+days);d.setHours(Math.floor(minutes/60),minutes%60,0,0);
    return d.getHours()===Math.floor(minutes/60)&&d.getMinutes()===minutes%60?+d:NaN;
  };
  const endDay=bound(end,0)>Math.min(now,calls.window.to)?-1:0;
  const from=bound(start,endDay-(start>end?1:0)),to=bound(end,endDay);
  if(!Number.isFinite(from)||!Number.isFinite(to))return 'That local time falls in a clock change. State the exact date and time.';
  const groups=calls.groups.flatMap(c=>{
    const records=c.records?.filter(r=>r.at>=from&&r.at<to)??[];
    return records.length?[{...c,records,count:records.length,newCount:records.filter(r=>r.isNew).length,lastAt:Math.max(...records.map(r=>r.at))}]:[];
  });
  return 'Missed calls between '+new Date(from).toLocaleString()+' and '+new Date(to).toLocaleString()+': '+(groups.length?groups.map((g,i)=>(i+1)+'. '+callText(g)).join('. '):'No matching calls returned')+'.'+(from<calls.window.from||to>calls.window.to||calls.truncated?' Coverage is partial.':'');
}
export function localSourceNarration(item:Briefing){
  const out:string[]=[];
  const conflicts=conflictCount(item);
  if(conflicts)out.push(conflicts+' overlapping timed Calendar event pairs. Check your schedule.');
  const dateOverlaps=allDayOverlaps(item).length;
  const possible=possibleEmailConflicts(item).length;if(possible)out.push(possible+' possible email and Calendar timing overlaps; verify the email time zone and duration.');
  if(dateOverlaps)out.push(dateOverlaps+' Calendar pairs share dates with an all-day event; not necessarily timed conflicts.');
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
  if(item.incrementalReview)out.push(item.incrementalReview.newReviewed+' newly reviewed unread messages, '+item.incrementalReview.previouslyReviewed+' previously scanned in this batch.'+(item.incrementalReview.previouslyPresented!==undefined?' '+item.incrementalReview.previouslyPresented+' already acknowledged. '+(item.incrementalReview.pendingReoffered??0)+' unacknowledged messages offered again.':'')+(item.incrementalReview.newlyReceived!==undefined?' '+item.incrementalReview.newlyReceived+' arrived since the last completed scan; other newly reviewed messages may be historical.':' Arrival age not yet established.')+(item.incrementalReview.sweepComplete?'':' More unread messages may remain.'));
  return out.join(' ');
}
export const readSelection=(item:Briefing,choice:BriefingSelection):{text:string;selection?:BriefingSelection}=>{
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

export function contextualRead(item:Briefing,question:string,now=Date.now(),previous?:BriefingSelection):{text:string;selection?:BriefingSelection;focus?:BriefingSelection['kind']}|null{
  const q=question.toLowerCase().trim().replace(/[?.!]+$/,'');
  if(/^(?:what (?:is|should i) (?:prioritize|do) first|what needs my attention|show (?:my )?priorities|what is urgent)$/.test(q)){
    const entries=priorityTimeline(item,now);
    return {text:entries.length?entries.slice(0,8).map(x=>x.title+' ('+x.sources.join(', ')+')').join('. ')+'. Check original sources for exact obligations.':'No prioritized items in this saved briefing.'};
  }
  const detail=(choice:BriefingSelection)=>readSelection(item,choice);
  const callRange=missedCallsInRange(item,question,now);if(callRange)return {text:callRange};
  if(previous&&/^(?:tell me more(?: about (?:it|that|them|this))?|read (?:it|that|this) again|when is (?:that|it)|when was (?:that|it)|what time is (?:that|it)|who was (?:that|it))$/.test(q))return detail(previous);
  if(/^(?:what(?: is|'s) (?:my )?(?:next|upcoming) (?:reminder|alarm)|(?:show|read|list) (?:my )?(?:pending |upcoming )?(?:reminders|alarms))$/.test(q)){
    const kind=q.includes('alarm')?'alarm':'reminder';
    const rows=kind==='alarm'?item.local?.alarms:item.reminders;
    if(!rows?.length)return {text:'No '+kind+' returned in this briefing; the source may be unavailable.'};
    const sorted=rows.map((a,index)=>({a,index})).filter(x=>new Date(x.a.at).getTime()>=now).sort((a,b)=>new Date(a.a.at).getTime()-new Date(b.a.at).getTime());
    return sorted.length?(q.includes('next')?detail({kind,index:sorted[0]!.index}):{text:sorted.slice(0,10).sort((a,b)=>a.index-b.index).map(x=>(x.index+1)+'. '+detail({kind,index:x.index}).text).join('. '),focus:kind }):{text:'No future '+kind+' in this snapshot.'};
  }
  if(/^(?:are there any|show|tell me about|what are my) (?:schedule |calendar )?conflicts$/.test(q)){
    const pairs=conflictPairs(item),allDay=allDayOverlaps(item);return {text:[
      pairs.length?pairs.slice(0,10).map(([a,b])=>clean(a.title)+' overlaps '+clean(b.title)).join('. ')+'.':'No timed overlap among saved Calendar events.',
      ...possibleEmailConflicts(item).slice(0,10).map(p=>p.subject+' mentions '+p.timing+' during '+p.event+' (possible overlap, verify time zone and duration).'),
      ...allDay.slice(0,10).map(([a,b])=>clean(a.title)+' shares a date with '+clean(b.title)+' (all-day overlap, not a timed conflict).'),
      item.calendarTruncated?'Calendar coverage is partial.':'Other events may exist.'
    ].join(' ')};
  }
  if(/^(?:what are my|show|list|tell me about) (?:upcoming |possible )?deadlines$/.test(q)){
    const due=(item.gmailDigest?.highlights??[]).flatMap(h=>(h.actions??[]).filter(a=>deadlineCue(a.kind,a.timing)).map(a=>clean(h.subject)+': '+clean(a.timing??'deadline mentioned, exact time not stated')+' (email cue; verify)'));
    const calendar=item.events.filter(e=>calendarDeadline(e.title)).map(e=>clean(e.title)+': '+(e.allDay?'all day '+e.start:new Date(e.start).toLocaleString())+' (Calendar title suggests deadline)');
    const entries=[...new Set([...calendar,...due])];
    return {text:entries.length?entries.join('. ')+'. Exact obligations must be verified in the original sources.':'No deadline cue in these saved highlights or events. This does not mean no deadlines exist.'};

  }
  if(/^(?:who called me(?: while i was sleeping)?|(?:what|show me) (?:my )?missed calls|missed calls)$/.test(q)){
    const calls=item.local?.calls;
    if(calls?.status!=='available')return {text:'Missed-call history was not available in this briefing.'};
    const groups=calls.groups;
    return {text:(groups.length?groups.map((g,i)=>(i+1)+'. '+callText(g)).join('. '):'No missed calls returned')+'. This covers the last 24 hours, not a detected sleep interval. To narrow it, say the clock range, for example between 2 AM and 8 AM.'+(calls.truncated?' History is partial.':''),...(groups.length===1?{selection:{kind:'call',index:0} as const}:groups.length?{focus:'call' as const}:{})};
  }
  if(/^(?:what is|what's|when is|when's) my next (?:meeting|event|appointment)$/.test(q)){
    const event=upcomingEvents(item,now)[0];
    return {text:event?clean(event.title)+' starts at '+new Date(event.start).toLocaleString()+'.':'No next timed event in this saved briefing. Calendar may contain more.',...(event?{selection:{kind:'event',index:item.events.findIndex(e=>e.id===event.id)} as const}:{})};
  }
  const n=/^(?:read|tell me (?:more )?about|show) (?:the )?(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|[1-9]|[1-4][0-9]|50) (?:email|missed call|caller|event|meeting|reminder|alarm)$/.exec(q);
  if(n){
    const index=/^\d/.test(n[1]!)?Number(n[1])-1:['first','second','third','fourth','fifth','sixth','seventh','eighth','ninth','tenth'].indexOf(n[1]!);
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
  const add=(title:string,at:number,rank:number,source:string,key:string)=>{
    if(!Number.isFinite(at))return;
    const existing=entries.get(key);
    if(existing){existing.sources=[...new Set([...existing.sources,source])];existing.rank=Math.min(rank,existing.rank);}
    else entries.set(key,{key,title:clean(title),at,rank,sources:[source]});
  };
  const today=localDay(now),nextDay=localDay(now+86400000);
  const events=[...new Map(item.events.map(e=>[e.id,e])).values()];
  for(const e of events){
    if(e.allDay){
      if(e.end>today)add(e.title+' (all day '+e.start+')',Math.max(now,Date.parse(e.start)),e.start<=today&&calendarDeadline(e.title)?0:e.start<=today?1:2,'Calendar','event:'+e.id);
    }else if(Date.parse(e.end)>=now)add(e.title||'Calendar event',Date.parse(e.start),Date.parse(e.start)-now<=3600000?0:calendarDeadline(e.title)&&Date.parse(e.start)-now<=86400000?1:2,'Calendar','event:'+e.id);
  }
  for(const a of item.local?.alarms??[]){
    if(a.at<now)continue;
    const linked=events.find(e=>e.id===a.eventId),prior=linked?entries.get('event:'+linked.id):undefined;
    // Known Calendar identity, not a guessed title match.
    if(prior){prior.sources=[...new Set([...prior.sources,'device alarm at '+new Date(a.at).toLocaleString()])];prior.rank=Math.min(prior.rank,a.at-now<=3600000?0:2);continue;}
    add(a.label,a.at,a.at-now<=3600000?0:2,'device alarm','alarm:'+a.id);
  }
  for(const r of item.reminders??[])if(Date.parse(r.at)>=now)add('Buddy reminder',Date.parse(r.at),Date.parse(r.at)-now<=3600000?0:2,'Buddy reminder','reminder:'+r.id);
  for(const [i,c] of (item.local?.calls.groups??[]).entries())if(c.newCount)add(c.name,c.lastAt,c.count>1?1:3,'missed call ('+c.count+')','call:'+i);
  const highlights=item.gmailDigest?.highlights??[];
  const links=highlights.map(h=>{
    const eventCues=(h.actions??[]).filter(a=>a.kind==='interview'||a.kind==='assessment');
    const cue=eventCues.length===1?eventCues[0]:undefined,when=literalTiming(cue?.timing);
    if(!when?.clock||!cue||!(cue.kind==='interview'||cue.kind==='assessment'))return [];
    const kind=cue.kind;
    return events.filter(e=>{
      const event=/^(\d{4}-\d{2}-\d{2})T(\d{2}:[0-5]\d)/.exec(e.start);
      const timeMatches=when.at!==undefined?Date.parse(e.start)===when.at:event?.[1]===when.day&&event?.[2]===when.clock;
      return !e.allDay&&timeMatches&&entityMatch(h.subject,e.title,kind)!=='none';
    });
  });
  for(const [i,h] of highlights.entries())if(h.actionCue||h.category==='career'){
    const actions=h.actions??[];
    const deadline=actions.find(a=>deadlineCue(a.kind,a.timing));
    const eventCues=actions.filter(a=>a.kind==='interview'||a.kind==='assessment');
    const eventCue=eventCues.length===1?eventCues[0]:undefined;
    const timing=deadline?.timing??eventCue?.timing??actions.find(a=>a.timing)?.timing;
    const when=literalTiming(timing);
    const candidates=links[i]??[];
    const existing=candidates.length===1&&links.filter(group=>group.some(event=>event.id===candidates[0]!.id)).length===1&&eventCue&&(eventCue.kind==='interview'||eventCue.kind==='assessment')&&
      entityMatch(h.subject,candidates[0]!.title,eventCue.kind)==='strong'?entries.get('event:'+candidates[0]!.id):undefined;
    if(existing){
      existing.sources=[...new Set([...existing.sources,'possibly related email: '+clean(h.subject)+' (verify)'])];
      // A separate response deadline is not the event start and stays visible.
      if(!deadline||deadline.timing===eventCue?.timing)continue;
    }
    const rank=deadline&&(!when||when.day<=nextDay)?1:eventCue||h.actionCue?2:3;
    // Unzoned email timing is deliberately not treated as a confirmed instant.
    // A date-only cue can rank within a day, not prove lateness or a conflict.
    const at=when?.at??(when?Date.parse(when.day+'T00:00:00Z'):now);
    add(h.subject+(timing?' — '+timing:''),at,rank,'email (unverified timing/action)','email:'+i);
  }
  return [...entries.values()].sort((a,b)=>a.rank-b.rank||a.at-b.at||a.key.localeCompare(b.key));
}

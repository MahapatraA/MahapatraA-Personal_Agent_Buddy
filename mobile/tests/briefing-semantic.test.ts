import {describe,it,expect} from 'vitest';
import {authorizedSnapshot,semanticContext,resolveBriefingMeaning} from '../src/briefing-semantic';
import {priorityTimeline,allDayOverlaps,contextualRead} from '../src/briefing-context';
import {literalTiming} from '../src/briefing-timing';
import type {Briefing} from '../src/api';
const now=Date.parse('2031-01-02T08:00:00Z');
const item={localDate:'2031-01-02',slot:'08:00',sourceStatus:'available',calendarStatus:'available',
  generatedAt:'2031-01-02T08:00:00Z',emails:[],gmailDigest:{highlights:[{subject:'Acme interview invitation',excerpt:'Private text',actionCue:true,actions:[{kind:'interview',timing:'for 3 January 2031 at 09:00 AM'}]},{subject:'Beta assessment',actionCue:true,actions:[{kind:'assessment',timing:'by 2031-01-04'}]}]},
  events:[{id:'e1',title:'Acme interview',start:'2031-01-03T09:00:00Z',end:'2031-01-03T10:00:00Z',allDay:false},{id:'e2',title:'Project deadline',start:'2031-01-03',end:'2031-01-04',allDay:true}],
  reminders:[{id:'r',at:'2031-01-02T08:30:00Z'}],local:{calls:{status:'available',groups:[{name:'Alice Private',number:'+919999999999',count:2,newCount:1,lastAt:now-1000}],truncated:false},alarmStatus:'available',alarms:[{id:'a',label:'Study alarm',eventId:'none',at:now+3600000}]}} as unknown as Briefing;
describe('semantic local briefing references',()=>{
  it('exports only ordinal descriptors and matches a name locally',()=>{
    const c=semanticContext(item,'Tell me about Acme',undefined,{call:0});
    expect(c.sources.find(s=>s.kind==='email')).toMatchObject({matches:[0]});
    expect(c.sources.find(s=>s.kind==='call')).toMatchObject({previous:0});
    const payload=JSON.stringify(c);
    for(const secret of ['Private text','Alice Private','+919999999999','Study alarm','2031-01-03T09:00:00Z'])expect(payload).not.toContain(secret);
    expect(resolveBriefingMeaning(item,c,{intent:'detail',target:{kind:'email',selector:'matched'}},now)).toMatchObject({kind:'reply',selection:{kind:'email',index:0}});
  });
  it('retains cross-source pronouns and canonicalizes exact proposals, not executable prose',()=>{
    const c=semanticContext(item,'Could you remind me fifteen minutes before that?',{kind:'event',index:0},{email:0,call:0});
    expect(resolveBriefingMeaning(item,c,{intent:'reminder',target:{kind:'event',selector:'selected'},minutes:15},now)).toEqual({kind:'command',text:'Remind me 15 minutes before that event',selection:{kind:'event',index:0}});
    expect(resolveBriefingMeaning(item,c,{intent:'calendar',target:{kind:'email',selector:'previous'}},now)).toMatchObject({kind:'command',text:'Schedule that interview in my Calendar'});
    expect(resolveBriefingMeaning(item,c,{intent:'callback',target:{kind:'call',selector:'previous'}},now)).toMatchObject({kind:'command',text:'Call that person back'});
    expect(resolveBriefingMeaning(item,c,{intent:'detail',target:{kind:'reminder',selector:'next'}},now)).toMatchObject({kind:'reply',selection:{kind:'reminder',index:0}});
    expect(resolveBriefingMeaning(item,c,{intent:'detail',target:{kind:'alarm',selector:'next'}},now)).toMatchObject({kind:'reply',selection:{kind:'alarm',index:0}});
  });
  it('clarifies ambiguous matches and removes revoked sources before classification or local rendering',()=>{
    const c=semanticContext({...item,gmailDigest:{...item.gmailDigest!,highlights:[item.gmailDigest!.highlights[0]!,item.gmailDigest!.highlights[0]!] }},'Tell me about Acme');
    expect(resolveBriefingMeaning(item,c,{intent:'detail',target:{kind:'email',selector:'matched'}})).toMatchObject({kind:'reply',text:expect.stringContaining('Which item')});
    const masked=authorizedSnapshot(item,{gmail:false,calendar:true,reminders:false,jobs:false},false);
    expect(semanticContext(masked,'Read my mail').sources.map(s=>s.kind)).toEqual(['event']);
    expect(contextualRead(masked,'Who called me')?.text).toContain('not available');
  });
  it('keeps distinct same-title Calendar events, date-only overlaps and source provenance',()=>{
    const timeline=priorityTimeline(item,now);
    expect(timeline.find(t=>t.key==='event:e1')?.sources.join(' ')).toContain('possibly related email');
    expect(timeline.find(t=>t.key==='event:e2')?.title).toContain('all day');
    expect(allDayOverlaps(item)).toHaveLength(1);
    expect(contextualRead(item,'What are my deadlines')?.text).toContain('Project deadline');
    expect(priorityTimeline({...item,events:[item.events[0]!,{...item.events[0]!,id:'e3'}]},now).filter(e=>e.key.startsWith('event:'))).toHaveLength(2);
    expect(literalTiming('by 2031-01-03 at 11:59 PM UTC')).toEqual({day:'2031-01-03',clock:'23:59',at:Date.parse('2031-01-03T23:59:00Z')});
    expect(literalTiming('by tomorrow')).toBeNull();
  });
});

it('narrows missed calls to a user-supplied sleep clock range without inventing sleep detection',async()=>{
  const {missedCallsInRange}=await import('../src/briefing-context');
  const day=new Date(2031,0,3,9,0),base=+new Date(2031,0,3,0,0);
  const local={...item.local!,calls:{status:'available' as const,truncated:false,window:{from:+day-86400000,to:+day},groups:[{name:'Alice',number:'+919999999999',count:2,newCount:1,lastAt:base+7*3600000,records:[{at:base+1*3600000,isNew:false},{at:base+7*3600000,isNew:true}]}]}};
  expect(missedCallsInRange({...item,local},'Who called me between 2 AM and 8 AM?',+day)).toContain('1 missed, 1 not previously summarized');
  expect(missedCallsInRange({...item,local},'between 2 and 8',+day)).toContain('State two distinct clock times');
});

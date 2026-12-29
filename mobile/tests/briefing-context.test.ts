import { describe,it,expect } from 'vitest';
import {summarizeMissedCalls} from '../src/missed-calls';
import {contextualRead,conflictCount,localSourceNarration} from '../src/briefing-context';
import type {Briefing} from '../src/api';
describe('local missed calls and briefing context',()=>{
  it('groups permitted numbers, counts newly seen and never merges unknown callers',()=>{
    const summary=summarizeMissedCalls({truncated:true,items:[
      {id:'1',name:'A',number:'+123456',at:10},{id:'2',name:'A',number:'+123456',at:20},
      {id:'3',name:null,number:null,at:30},{id:'4',name:null,number:null,at:40},{id:'2',name:'A',number:'+123456',at:20}
    ]},new Set(['1']),1,50);
    expect(summary.summary.groups).toHaveLength(3);
    expect(summary.summary.groups.find(g=>g.number==='+123456')).toMatchObject({count:2,newCount:1,lastAt:20});
    expect(summary.summary.truncated).toBe(true);
  });
  it('reads selected references and reports conflicts without sending raw data',()=>{
    const item={sourceStatus:'available',calendarStatus:'available',events:[
      {id:'1',title:'Meeting',start:'2031-01-02T08:00:00Z',end:'2031-01-02T09:00:00Z',allDay:false},
      {id:'2',title:'Interview',start:'2031-01-02T08:30:00Z',end:'2031-01-02T09:30:00Z',allDay:false}
    ],gmailDigest:{highlights:[{subject:'First',excerpt:'One'},{subject:'Second',excerpt:'Two'}]},local:{calls:{status:'denied',groups:[],truncated:false},alarmStatus:'unavailable',alarms:[]}} as unknown as Briefing;
    expect(contextualRead(item,'Read the second email')?.selection).toEqual({kind:'email',index:1});
    expect(contextualRead(item,'What is my next meeting?',Date.parse('2031-01-02T07:00:00Z'))?.text).toContain('Meeting');
    expect(conflictCount(item)).toBe(1);
    expect(localSourceNarration(item)).toContain('Missed-call history unavailable');
  });
});

it('keeps typed references for cross-turn reads and links an alarm to a matching Calendar ID',async()=>{
  const {priorityTimeline}=await import('../src/briefing-context');
  const start='2031-01-02T08:00:00Z',now=Date.parse(start)-30*60000;
  const item={sourceStatus:'available',calendarStatus:'available',events:[{id:'e',title:'Interview',start,end:'2031-01-02T09:00:00Z',allDay:false}],emails:[],local:{calls:{status:'available',groups:[],truncated:false},alarmStatus:'available',alarms:[{id:'a',eventId:'e',label:'Interview',at:Date.parse(start)-15*60000}]}} as unknown as Briefing;
  const chosen=contextualRead(item,'What is my next meeting?',now)?.selection;
  expect(chosen).toEqual({kind:'event',index:0});
  expect(contextualRead(item,'Tell me more about it',now,chosen)?.text).toContain('Interview');
  const timeline=priorityTimeline(item,now);
  expect(timeline).toHaveLength(1);expect(timeline[0]?.sources).toEqual(['Calendar',expect.stringContaining('device alarm')]);
  expect(timeline[0]?.rank).toBe(0);
});

it('groups only unique timed email-event matches with distinguishing title tokens',async()=>{
 const {priorityTimeline}=await import('../src/briefing-context');
 const start='2031-01-03T09:00:00+05:30',now=Date.parse(start)-3600000;
 const event={id:'1',title:'Acme Interview',start,end:'2031-01-03T10:00:00+05:30',allDay:false};
 const highlight={subject:'Acme Interview invitation',actionCue:true,actions:[{kind:'interview',timing:'on 2031-01-03 at 09:00 AM'}]};
 const item={events:[event],gmailDigest:{highlights:[highlight]}} as unknown as Briefing;
 expect(priorityTimeline(item,now)).toHaveLength(1);
 expect(priorityTimeline(item,now)[0]?.sources.join(' ')).toContain('possibly related email');
 expect(priorityTimeline({...item,events:[event,{...event,id:'2',title:'Acme Interview round 2'}]},now)).toHaveLength(3);
});

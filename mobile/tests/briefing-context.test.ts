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

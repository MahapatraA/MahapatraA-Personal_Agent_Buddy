import { expect,it } from 'vitest';
import type { Briefing, FreshResult } from '../src/api';
import { applyQueryResult,queryIntent,latestOrdinal,isQueryPage,bareOrdinalIndex } from '../src/briefing-query-context';
import { contextualRead,readSelection,priorityTimeline } from '../src/briefing-context';
import { entityMatch } from '../src/briefing-entity-match';
const baseline={ localDate:'2031-01-01',generatedAt:'2031-01-01T08:00:00Z',sourceStatus:'available',calendarStatus:'available',emails:[],gmailDigest:{highlights:[{subject:'Old briefing',excerpt:'Old',actionCue:false}]},events:[{id:'old',title:'Old meeting',start:'2031-01-02T09:00:00Z',end:'2031-01-02T10:00:00Z',allDay:false}] } as unknown as Briefing;
it('replaces each source independently, never selecting a stale numbered result after expiry',()=>{
 const result={kind:'email',runId:'new',digest:{highlights:[{subject:'Fresh first',excerpt:'First',actionCue:false},{subject:'Fresh second',excerpt:'Second',actionCue:false}],complete:true}} as unknown as FreshResult;
 const item=applyQueryResult(baseline,'email',result);
 const choice=latestOrdinal('Read the second one','email')!;
 expect(readSelection(item,choice)?.text).toContain('Fresh second');
 expect(contextualRead(item,'Tell me more about it',Date.now(),choice)?.text).toContain('Fresh second');
 expect(item.events).toEqual(baseline.events);
 const removed=applyQueryResult(item,'email',null);
 expect(readSelection(removed,choice)?.text??'').not.toContain('Old briefing');
 expect(removed.gmailDigest).toBeNull();
 expect(applyQueryResult(removed,'event',null).events).toEqual([]);
});
it('recognizes fresh filter, history and page requests separately from local action references',()=>{
 expect(queryIntent('Show emails from recruiter@example.com yesterday')).toBe('email');
 expect(queryIntent('Show Calendar events between 2030-12-01 and 2030-12-03')).toBe('event');
 expect(queryIntent('More events')).toBe('event');
 expect(bareOrdinalIndex('the second one')).toBe(1);
 expect(latestOrdinal('read the second','call')).toEqual({kind:'call',index:1});
 expect(latestOrdinal('read the second')).toBeUndefined();
 expect(isQueryPage('Show me more emails')).toBe(true);
 expect(queryIntent('Schedule that interview')).toBeUndefined();
 expect(queryIntent('What other unread emails do I have')).toBeUndefined();
});
it('requires strong reciprocal identity, including rounds and distinguishing numbers',()=>{
 expect(entityMatch('Acme Technical Interview Round 2','ACME tech screen R2','interview')).toBe('strong');
 expect(entityMatch('Acme Interview Round 1','Acme interview round 2','interview')).toBe('none');
 expect(entityMatch('Acme interview 1','Acme interview 2','interview')).toBe('none');
 expect(entityMatch('Acme OA','Acme coding test','assessment')).toBe('strong');
 expect(entityMatch('Acme interview','Acme Labs interview','interview')).toBe('none');
 expect(entityMatch('Acme interview','Acme technical interview','interview')).toBe('possible');
 const start='2031-01-03T09:00:00+05:30', now=Date.parse(start)-3600000;
 const item={events:[{id:'1',title:'Acme tech screen R2',start,end:'2031-01-03T10:00:00+05:30',allDay:false}],gmailDigest:{highlights:[{subject:'Acme technical interview round 2',actionCue:true,actions:[{kind:'interview',timing:'on 2031-01-03 at 09:00 AM'}]}]}} as unknown as Briefing;
 expect(priorityTimeline(item,now)).toHaveLength(1);
 expect(priorityTimeline({...item,events:[...item.events,{...item.events[0]!,id:'2'}]},now)).toHaveLength(3);
 expect(priorityTimeline({...item,gmailDigest:{...item.gmailDigest!,highlights:[...item.gmailDigest!.highlights,...item.gmailDigest!.highlights]}},now)).toHaveLength(3);
});

it('routes who emailed questions to fresh Gmail instead of old briefing highlights',()=>{
  expect(queryIntent('Who emailed me yesterday?')).toBe('email');
  expect(queryIntent('Which recruiter emailed me today?')).toBe('email');
});

it('resolves an unqualified page only against the latest current query, and maintains numbered local lists',()=>{
 expect(queryIntent('Next page','event')).toBe('event');
 expect(queryIntent('Continue','email')).toBe('email');
 expect(queryIntent('Next page')).toBeUndefined();
 const item={...baseline,reminders:[{id:'a',at:'2031-01-03T09:00:00Z'},{id:'b',at:'2031-01-03T10:00:00Z'}]} as unknown as Briefing;
 const list=contextualRead(item,'List my reminders',Date.parse('2031-01-01T00:00:00Z'));
 expect(list).toMatchObject({focus:'reminder',text:expect.stringContaining('2. Buddy reminder')});
 expect(latestOrdinal('the second one',list?.focus)).toEqual({kind:'reminder',index:1});
});

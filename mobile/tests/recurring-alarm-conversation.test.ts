import { expect,it } from 'vitest';
import { parseAlarmMutation,resolveAlarmReference,recurringEntries } from '../src/recurring-alarm-conversation';
import type { EventAlarmStatus } from '../src/event-alarm';
const item=(id:string,label:string,time:string,days:number[])=>({id,label,eventId:'buddy-reminder:'+id,start:10000,at:10000,recurrence:{time,zone:'UTC',days}} as EventAlarmStatus['items'][number]);
it('clarifies ambiguity and binds numbered and pronoun references only to the presented records',()=>{
  const entries=recurringEntries([item('a','Wake','08:00',[1,2,3,4,5,6,7]),item('b','Study','09:00',[1,3]),{...item('c','Calendar','09:00',[1]),eventId:'other'}]);
  const mutation=parseAlarmMutation('Cancel my morning alarm');
  expect(mutation).toEqual({kind:'cancel',reference:'morning'});
  expect(resolveAlarmReference(entries,'morning').map(e=>e.id)).toEqual(['a','b']);
  expect(resolveAlarmReference(entries,'second')).toEqual([]);
  expect(resolveAlarmReference(entries,'second',{choices:['a','b']})[0]?.id).toBe('b');
  expect(resolveAlarmReference(entries,'it',{selected:'a'})[0]?.id).toBe('a');
  expect(resolveAlarmReference(entries,'it',{selected:'deleted'})).toEqual([]);
  expect(resolveAlarmReference(entries,'daily')[0]?.id).toBe('a');
});
it('parses explicit mutations, weekday modifications and spoken clarification without guessing',()=>{
  expect(parseAlarmMutation('Hey Buddy, change my daily alarm to 7 AM')).toEqual({kind:'change',reference:'daily',time:'07:00'});
  expect(parseAlarmMutation('Change that alarm to every Monday and Wednesday at six PM')).toEqual({kind:'change',reference:'that',time:'18:00',days:[1,3]});
  const prior=parseAlarmMutation('Change my morning alarm to 7');
  expect(prior).toMatchObject({ambiguousHour:'7'});
  if(!prior||prior==='invalid')throw Error('missing draft');
  expect(parseAlarmMutation('choose Study',prior)).toMatchObject({reference:'study'});
  expect(parseAlarmMutation('PM',prior)).toMatchObject({time:'19:00'});
  expect(parseAlarmMutation('Cancel all alarms')).toBe('invalid');
  expect(parseAlarmMutation('Cancel it')).toBeNull();
});

import {describe,it,expect,vi} from 'vitest';
import {reconcileFollowingAlarms} from '../src/calendar-alarm-reconciliation';
import type {CalendarAlarmStatus} from '../src/api';
const row={id:'local',eventId:'event',connectionId:'original',start:2000,at:1000};
describe('authorized local Calendar alarm reconciliation',()=>{
  it('does not mutate fixed or standalone alarms, and passes exact original snapshot and explicit state',async()=>{
    const fixed={...row,id:'fixed',connectionId:undefined};
    const standalone={...row,id:'standalone',label:'local'};
    const lookup=vi.fn(async():Promise<CalendarAlarmStatus>=>({connectionId:'original',status:'available',items:[{id:'event',state:'timed',start:'2031-01-01T00:00:00.000Z'}]}));
    const apply=vi.fn(async()=>true);
    expect(await reconcileFollowingAlarms([row,fixed,standalone],lookup,()=>true,apply)).toEqual({changed:1,unavailable:0});
    expect(lookup).toHaveBeenCalledExactlyOnceWith('original',['event']);
    expect(apply).toHaveBeenCalledExactlyOnceWith(row,'timed',Date.parse('2031-01-01T00:00:00.000Z'));
  });
  it('retains missing, duplicated, unavailable or wrong-connection evidence; stops on account change',async()=>{
    const apply=vi.fn(async()=>true);
    for(const result of [{connectionId:'original',status:'available',items:[]},{connectionId:'other',status:'connection_changed',items:[]},
      {connectionId:'original',status:'available',items:[{id:'event',state:'cancelled'},{id:'event',state:'timed',start:'2031-01-01T00:00:00.000Z'}]}] as CalendarAlarmStatus[]) {
      expect(await reconcileFollowingAlarms([row],async()=>result,()=>true,apply)).toEqual({changed:0,unavailable:1});
    }
    let current=true;
    await reconcileFollowingAlarms([row],async()=>{current=false;return {connectionId:'original',status:'connection_changed',items:[]};},()=>current,apply);
    expect(apply).not.toHaveBeenCalled();
    expect(await reconcileFollowingAlarms([row],async()=>({connectionId:'original',status:'connection_changed',items:[]}),()=>true,apply)).toEqual({changed:1,unavailable:0});
    expect(apply).toHaveBeenCalledWith(row,'connection_changed',null);
  });
});

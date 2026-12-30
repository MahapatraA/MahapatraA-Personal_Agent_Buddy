import { expect,it,vi } from 'vitest';
const native=vi.hoisted(()=>({eventAlarmStatus:vi.fn(),grantCalendarAlarmWatch:vi.fn(),setCalendarAlarmWatch:vi.fn()}));
vi.mock('react-native',()=>({Platform:{OS:'android'}}));
vi.mock('expo',()=>({requireOptionalNativeModule:()=>native}));
vi.mock('../src/briefing-alarm',()=>({briefingAlarm:{permission:vi.fn()}}));
import { eventAlarm } from '../src/event-alarm';
const connection='00000000-0000-4000-8000-000000000004';
const row={id:'00000000-0000-4000-8000-000000000001',eventId:'event',start:1000,at:500,ringing:false,connectionId:connection};
const status={supported:true,exact:true,notifications:true,fullscreen:true,audible:true,
  items:[row,{...row,id:'00000000-0000-4000-8000-000000000002',eventId:'fixed',connectionId:undefined}],
  backgroundWatch:{enabled:true,expiresAt:0,lastCheckedAt:0,scheduled:false}};
it('renews only explicitly followed events from the current account, after opt-in',async()=>{
  vi.resetAllMocks();
  const grant={origin:'https://buddy.example',token:'test',expiresAt:Date.now()+5*86400000};
  const api={calendarAlarmWatchGrant:vi.fn().mockResolvedValue(grant)};
  native.eventAlarmStatus.mockResolvedValue({...status,backgroundWatch:{...status.backgroundWatch,enabled:false}});
  await eventAlarm.renewBackgroundWatch('owner',api,()=>true);
  expect(api.calendarAlarmWatchGrant).not.toHaveBeenCalled();
  native.eventAlarmStatus.mockResolvedValue(status);
  await eventAlarm.renewBackgroundWatch('owner',api,()=>true);
  expect(api.calendarAlarmWatchGrant).toHaveBeenCalledExactlyOnceWith(connection,['event']);
  expect(native.grantCalendarAlarmWatch).toHaveBeenCalledExactlyOnceWith('owner',grant.origin,connection,['event'],grant.token,grant.expiresAt);
  native.grantCalendarAlarmWatch.mockClear();
  let current=true;api.calendarAlarmWatchGrant.mockImplementationOnce(async()=>{current=false;return grant});
  await eventAlarm.renewBackgroundWatch('owner',api,()=>current);
  expect(native.grantCalendarAlarmWatch).not.toHaveBeenCalled();
  api.calendarAlarmWatchGrant.mockClear();
  native.eventAlarmStatus.mockResolvedValue({...status,backgroundWatch:{...status.backgroundWatch,scheduled:true,expiresAt:grant.expiresAt,connection,ids:['event']}});
  await eventAlarm.renewBackgroundWatch('owner',api,()=>true);
  expect(api.calendarAlarmWatchGrant).not.toHaveBeenCalled();
});

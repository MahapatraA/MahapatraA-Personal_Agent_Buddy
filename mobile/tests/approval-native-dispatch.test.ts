import {it,expect,vi} from 'vitest';
const native=vi.hoisted(()=>({eventAlarmStatus:vi.fn(),addStandaloneAlarm:vi.fn(),addEventAlarm:vi.fn()}));
vi.mock('react-native',()=>({Platform:{OS:'android'}}));
vi.mock('expo',()=>({requireOptionalNativeModule:()=>native}));
vi.mock('../src/briefing-alarm',()=>({briefingAlarm:{}}));
import {eventAlarm} from '../src/event-alarm';

it('rechecks approval consent after the native permission/status callback and immediately before registration',async()=>{
  let release!:(status:unknown)=>void,current=true;
  native.eventAlarmStatus.mockImplementation(()=>new Promise(resolve=>{release=resolve;}));
  const future=new Date(Date.now()+3600000).toISOString();
  const pending=eventAlarm.addStandalone('owner','00000000-0000-4000-8000-000000000001','Interview',future,undefined,()=>current);
  const rejected=expect(pending).rejects.toThrow('consent changed');
  await vi.waitFor(()=>expect(native.eventAlarmStatus).toHaveBeenCalledOnce());
  current=false;
  release({supported:true,exact:true,notifications:true,fullscreen:false,audible:true,items:[]});
  await rejected;
  expect(native.addStandaloneAlarm).not.toHaveBeenCalled();
});

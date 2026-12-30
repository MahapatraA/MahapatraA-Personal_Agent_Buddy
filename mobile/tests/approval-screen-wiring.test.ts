import {expect,it,vi} from 'vitest';
import type {Approval,BuddyApi} from '../src/api';
const h=vi.hoisted(()=>({state:0,ref:0,refs:{} as Record<number,unknown>,seed:[] as unknown[],alert:vi.fn(),status:vi.fn(),add:vi.fn(),app:{currentState:'active'}}));
vi.mock('react',async()=>{
  const real=await vi.importActual<typeof import('react')>('react');
  return {...real,useState:(initial:unknown)=>[h.seed[h.state++]??(typeof initial==='function'?initial():initial),vi.fn()],useRef:(current:unknown)=>({current:h.refs[h.ref++]??current}),useCallback:(f:unknown)=>f};
});
vi.mock('react-native',()=>({Alert:{alert:h.alert},AppState:h.app,StyleSheet:{create:(s:unknown)=>s},View:'View',Modal:'Modal',Platform:{OS:'android'}}));
vi.mock('@react-navigation/native',()=>({useFocusEffect:()=>undefined}));
vi.mock('../src/ui',()=>({Button:'Button',Text:'Text',PageScroll:'Scroll',Notice:'Notice',Busy:'Busy',Switch:'Switch',TextInput:'TextInput'}));
vi.mock('../src/event-alarm',()=>({eventAlarm:{status:h.status,addStandalone:h.add}}));
vi.mock('expo',()=>({requireOptionalNativeModule:()=>null}));
vi.mock('expo-crypto',()=>({randomUUID:()=> '00000000-0000-4000-8000-000000000009'}));
vi.mock('../src/session',()=>({preferenceOrigin:()=>'https://buddy.example'}));
vi.mock('../src/native-voice',()=>({voice:{snapshot:()=>({phase:'idle'}),cancelBriefing:async()=>undefined,speak:vi.fn()}}));
vi.mock('../src/briefing-local',()=>({collectLocalBriefing:vi.fn(),configureLocalCalls:vi.fn(),localCallsEnabled:vi.fn()}));
import BriefingsScreen from '../src/BriefingsScreen';
import ApprovalsScreen from '../src/ApprovalsScreen';

it('executes the real screen confirmation callback with the captured consent generation',async()=>{
  const row:Approval={id:'00000000-0000-4000-8000-000000000001',runId:'00000000-0000-4000-8000-000000000002',kind:'schedule_reminder',status:'pending',payload:{kind:'schedule_reminder',scheduledAt:'2031-01-01T01:00:00Z',deviceAlarm:{title:'Interview'}},fingerprint:'a'.repeat(64),resultId:null,errorCode:null,createdAt:'2031-01-01T00:00:00Z',expiresAt:'2031-01-01T00:10:00Z',decidedAt:null};
  const allowed={supported:true,exact:true,notifications:true,audible:true,standaloneSupported:true};
  h.state=0;h.seed=[[row],true,false,'',allowed,''];h.status.mockResolvedValue(allowed);
  let version=1,release!:(value:Approval)=>void;
  const decide=vi.fn(()=>new Promise<Approval>(resolve=>{release=resolve;}));
  const api={consentVersion:()=>version,decideApproval:decide,listApprovals:async()=>({items:[]})} as unknown as BuddyApi;
  const tree=ApprovalsScreen({api,owner:'owner',isCurrentOwner:()=>true});
  function find(node:unknown):{onPress:()=>void}|undefined{
    if(Array.isArray(node))return node.map(find).find(Boolean);
    if(!node||typeof node!=='object')return undefined;
    const {props} = node as {props?:{title?:string;onPress?:()=>void;children?:unknown}};
    if(props?.title==='Approve'&&props.onPress)return {onPress:props.onPress};
    return find(props?.children);
  }
  find(tree)!.onPress();
  h.alert.mock.calls[0][2][1].onPress();
  await vi.waitFor(()=>expect(decide).toHaveBeenCalledOnce());
  version++;
  release({...row,status:'executed',payload:null,resultId:row.id});
  await vi.waitFor(()=>expect(h.status).toHaveBeenCalledTimes(2));
  expect(h.add).not.toHaveBeenCalled();
});


it('blocks a stale confirmation from the real briefing proposal screen',async()=>{
  const row:Approval={id:'00000000-0000-4000-8000-000000000001',runId:'00000000-0000-4000-8000-000000000002',kind:'schedule_reminder',status:'pending',payload:{kind:'schedule_reminder',scheduledAt:'2031-01-01T01:00:00Z',deviceAlarm:{title:'Interview'}},fingerprint:'a'.repeat(64),resultId:null,errorCode:null,createdAt:'2031-01-01T00:00:00Z',expiresAt:'2031-01-01T00:10:00Z',decidedAt:null};
  const briefing={};
  h.alert.mockClear();h.state=0;h.ref=0;h.seed=[];
  h.seed[13]=briefing;h.seed[18]=true;h.seed[19]=row;
  h.refs={10:true,13:briefing,17:true};
  let version=1;
  const decide=vi.fn();
  const api={consentVersion:()=>version,decideApproval:decide} as unknown as BuddyApi;
  const tree=BriefingsScreen({api,owner:'owner',isCurrentOwner:()=>true,openChat:async()=>undefined});
  function find(node:unknown):{onPress:()=>void}|undefined{
    if(Array.isArray(node))return node.map(find).find(Boolean);
    if(!node||typeof node!=='object')return undefined;
    const {props}=node as {props?:{title?:string;onPress?:()=>void;children?:unknown}};
    if(props?.title==='Approve Buddy alarm'&&props.onPress)return {onPress:props.onPress};
    return find(props?.children);
  }
  find(tree)!.onPress();
  expect(h.alert).toHaveBeenCalledOnce();
  version++;
  h.alert.mock.calls[0][2][1].onPress();
  await Promise.resolve();
  expect(decide).not.toHaveBeenCalled();
});

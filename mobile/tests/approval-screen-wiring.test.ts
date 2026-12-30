import {expect,it,vi} from 'vitest';
import type {Approval,BuddyApi} from '../src/api';
const h=vi.hoisted(()=>({state:0,seed:[] as unknown[],alert:vi.fn(),status:vi.fn(),add:vi.fn(),app:{currentState:'active'}}));
vi.mock('react',async()=>{
  const real=await vi.importActual<typeof import('react')>('react');
  return {...real,useState:(initial:unknown)=>[h.seed[h.state++]??initial,vi.fn()],useRef:(current:unknown)=>({current}),useCallback:(f:unknown)=>f};
});
vi.mock('react-native',()=>({Alert:{alert:h.alert},AppState:h.app,StyleSheet:{create:(s:unknown)=>s},View:'View'}));
vi.mock('@react-navigation/native',()=>({useFocusEffect:()=>undefined}));
vi.mock('../src/ui',()=>({Button:'Button',Text:'Text',PageScroll:'Scroll',Notice:'Notice',Busy:'Busy'}));
vi.mock('../src/event-alarm',()=>({eventAlarm:{status:h.status,addStandalone:h.add}}));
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

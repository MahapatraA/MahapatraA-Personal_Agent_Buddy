import {it,expect,vi} from 'vitest';
const f=vi.hoisted(()=>({read:vi.fn(),granted:vi.fn(),get:vi.fn()}));
vi.mock('expo-secure-store',()=>({WHEN_UNLOCKED_THIS_DEVICE_ONLY:1,getItemAsync:f.get}));
vi.mock('expo-crypto',()=>({CryptoDigestAlgorithm:{SHA256:'sha'},digestStringAsync:async(_:string,data:string)=>data}));
vi.mock('../src/event-alarm',()=>({eventAlarm:{}}));
vi.mock('../src/native-telephony',()=>({missedCallDevice:{read:f.read,granted:f.granted}}));
import {chatCalls} from '../src/briefing-local';

it('checks owner and origin opt-in and native permission on both sides of a local call read',async()=>{
  const state=JSON.stringify({enabled:true,seen:[]});
  f.get.mockImplementation(async(key:string)=>key.includes('owner')&&key.includes('origin')?state:null);
  const read=()=>chatCalls('owner','origin',()=>true,10000);
  f.granted.mockResolvedValue(true);
  expect((await chatCalls('other','origin',()=>true)).available).toBe(false);
  expect((await chatCalls('owner','other',()=>true)).available).toBe(false);
  expect(f.read).not.toHaveBeenCalled();
  f.read.mockResolvedValue({status:'available',page:{items:['1','2'].map(id=>({number:'+1234',name:'Sam',at:500,id})),truncated:false}});
  f.granted.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  expect((await read()).rows).toEqual([]);
  expect((await read()).rows).toMatchObject([{label:'Sam',count:2}]);
  f.get.mockResolvedValueOnce(state).mockResolvedValueOnce(null);
  expect((await read()).rows).toEqual([]);
});

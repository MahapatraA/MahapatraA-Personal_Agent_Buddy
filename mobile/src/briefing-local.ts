import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import { eventAlarm } from './event-alarm';
import { missedCallDevice } from './native-telephony';
import { emptyCalls, summarizeMissedCalls, type MissedCallSummary } from './missed-calls';

import type { LocalBriefingSources } from './briefing-local-types';
const options = {keychainAccessible:SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY};
async function storageKey(owner:string,origin:string) {
  if (!owner || !origin) throw Error('Missing account scope');
  return 'buddy.missed.' + await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, JSON.stringify([owner,origin]));
}
type State = {enabled:boolean;seen:string[]};
async function readState(key:string):Promise<State> {
  const raw=await SecureStore.getItemAsync(key);
  if (!raw) return {enabled:false,seen:[]};
  const parsed=JSON.parse(raw);
  if(typeof parsed.enabled!=='boolean'||!Array.isArray(parsed.seen)||parsed.seen.length>256||parsed.seen.some((id:unknown)=>typeof id!=='string'||!/^\d{1,24}$/.test(id))) throw Error('Invalid local call state');
  return parsed;
}
export async function configureLocalCalls(owner:string,origin:string,enabled:boolean,current:()=>boolean) {
  const key=await storageKey(owner,origin);
  if (!current()) return false;
  if (!enabled) { await SecureStore.deleteItemAsync(key); return false; }
  if (!await missedCallDevice.request() || !current()) return false;
  const prior=await readState(key);
  if(!current()) return false;
  await SecureStore.setItemAsync(key,JSON.stringify({...prior,enabled:true}),options);
  return current();
}
export async function localCallsEnabled(owner:string,origin:string) {
  try { return (await readState(await storageKey(owner,origin))).enabled; } catch { return false; }
}
export async function collectLocalBriefing(owner:string,origin:string,includeReminders:boolean,current:()=>boolean,now=Date.now()):Promise<LocalBriefingSources> {
  const calls=async():Promise<MissedCallSummary>=>{
    try {
      const key=await storageKey(owner,origin), state=await readState(key);
      if(!state.enabled) return emptyCalls('not_requested');
      if(!current()) return emptyCalls('unavailable');
      const from=now-86400000;
      const result=await missedCallDevice.read(from,now);
      if(result.status!=='available'||!current()) return emptyCalls(result.status==='available'?'unavailable':result.status);
      const {summary,ids}=summarizeMissedCalls(result.page,new Set(state.seen),from,now);
      // Revalidate permission and account before committing the local history.
      if(!await missedCallDevice.granted()||!current()) return emptyCalls('unavailable');
      const latest=await readState(key);
      if(!latest.enabled||!current()) return emptyCalls('not_requested');
      await SecureStore.setItemAsync(key,JSON.stringify({enabled:true,seen:[...new Set([...latest.seen,...ids])].slice(-256)}),options);
      return current()?summary:emptyCalls('unavailable');
    } catch {return emptyCalls('unavailable');}
  };
  const alarms=async():Promise<Pick<LocalBriefingSources,'alarmStatus'|'alarms'>>=>{
    if(!includeReminders) return {alarmStatus:'not_requested',alarms:[]};
    try {
      const result=await eventAlarm.status(owner);
      if(!current()||!result.supported) return {alarmStatus:'unavailable',alarms:[]};
      return {alarmStatus:'available',alarms:result.items.filter(a=>a.at>=now&&a.scheduled!==false).map(a=>({id:a.id,at:a.at,label:a.label??'Calendar alarm',eventId:a.eventId}))};
    } catch {return {alarmStatus:'unavailable',alarms:[]};}
  };
  const [callSummary,alarmSummary]=await Promise.all([calls(),alarms()]);
  return {calls:callSummary,...alarmSummary};
}

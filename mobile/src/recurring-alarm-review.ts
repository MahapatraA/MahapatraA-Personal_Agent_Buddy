import { Alert } from 'react-native';
import { eventAlarm,type EventAlarmStatus,type RecurrenceRule } from './event-alarm';
import { describeRecurring,type AlarmMutation,type RecurringEntry } from './recurring-alarm-conversation';

/** Production recurring-alarm review controller. The displayed target and
 * proposed rule are captured once, and only the explicit button can dispatch.
 * A repeated callback cannot initiate a second native mutation. */
export function reviewRecurringAlarm(input:{
  owner:string; target:RecurringEntry; mutation:AlarmMutation; rule:RecurrenceRule; first:number|null;
  current:()=>boolean; busy:()=>boolean; setBusy:(value:boolean)=>void;
  notice:(value:string)=>void; applied:(result:EventAlarmStatus)=>void;
}) {
  const {owner,target,mutation,rule,first,current,busy,setBusy,notice,applied}=input;
  if(mutation.kind==='change' && (first===null || !Number.isSafeInteger(first) || first<=0)){notice('Alarm preview unavailable. Nothing changed.');return;}
  const until=performance.now()+90000;
  let consumed=false;
  const confirmText=mutation.kind==='cancel'?'Cancel the entire repeating series?':'Change to '+describeRecurring(target,rule)+'? Next: '+new Date(first!).toLocaleString();
  Alert.alert('Confirm recurring alarm',describeRecurring(target)+'\n'+confirmText,[
    {text:'Keep unchanged',style:'cancel',onPress:()=>{consumed=true;notice('Alarm unchanged.');}},
    {text:mutation.kind==='cancel'?'Cancel series':'Change alarm',onPress:()=>void(async()=>{
      if(consumed)return;
      consumed=true;
      if(!current()||performance.now()>until||busy()){notice('Alarm confirmation expired or consent changed. Nothing changed.');return;}
      setBusy(true);
      try{
        const result=mutation.kind==='cancel'?await eventAlarm.cancelRecurring(owner,target):await eventAlarm.editRecurring(owner,target,rule,first!);
        if(!current()){notice('Consent or session changed after dispatch. Device outcome not confirmed; check Calendar & alarms.');return;}
        applied(result);
        notice(mutation.kind==='cancel'?'Repeating series cancelled.':'Repeating alarm updated on this device.');
      }catch{if(current())notice('Alarm change was not confirmed. Review Calendar & alarms and request again.');}
      finally{setBusy(false);}
    })()}
  ],{cancelable:false});
}

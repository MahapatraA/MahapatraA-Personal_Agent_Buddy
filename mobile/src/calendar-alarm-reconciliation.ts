import type { CalendarAlarmStatus } from './api';
export type FollowedAlarm = {id:string;eventId:string;start:number;at:number;connectionId?:string;label?:string};
/** No inferred cancellations: exact, connection-bound provider evidence only.
 * Native mutation checks the original occurrence again, fencing stale responses. */
export async function reconcileFollowingAlarms(items:FollowedAlarm[],
  lookup:(connection:string,ids:string[])=>Promise<CalendarAlarmStatus>,current:()=>boolean,
  apply:(item:FollowedAlarm,state:string,nextStart:number|null)=>Promise<boolean>) {
  let changed=0,unavailable=0;
  const groups=new Map<string,FollowedAlarm[]>();
  for(const item of items) if(item.connectionId && !item.label) {
    const group=groups.get(item.connectionId)??[];
    group.push(item);groups.set(item.connectionId,group);
  }
  for(const [connection,list] of groups) {
    if(!current()) break;
    let result:CalendarAlarmStatus;
    try {result=await lookup(connection,[...new Set(list.map(item=>item.eventId))]);}
    catch {unavailable+=list.length;continue;}
    if(!current()) break;
    if(result.connectionId!==connection || result.status==='unavailable'){unavailable+=list.length;continue;}
    for(const item of list) {
      if(!current()) break;
      const matches=result.items.filter(event=>event.id===item.eventId);
      const event=matches.length===1?matches[0]:undefined;
      if(result.status!=='connection_changed' && (!event || event.state==='unavailable')) {unavailable++;continue;}
      const state=result.status==='connection_changed'?'connection_changed':event!.state;
      const next=state==='timed' && event?.state==='timed'?Date.parse(event.start):null;
      if(next!==null && !Number.isFinite(next)){unavailable++;continue;}
      try {if(await apply(item,state,next)) changed++;}catch{unavailable++;}
    }
  }
  return {changed,unavailable};
}

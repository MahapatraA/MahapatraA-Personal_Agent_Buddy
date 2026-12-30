import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import { z } from 'zod';
import { alarmTimes, standaloneRegistration } from './event-alarm-policy';
export { alarmTimes } from './event-alarm-policy';
import { briefingAlarm } from './briefing-alarm';
import type { CalendarAlarmStatus,BuddyApi } from './api';
import { reconcileFollowingAlarms } from './calendar-alarm-reconciliation';
const ruleSchema=z.object({zone:z.string().min(1).max(128),time:z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),days:z.array(z.number().int().min(1).max(7)).min(1).max(7).refine(days=>new Set(days).size===days.length)});
export type RecurrenceRule=z.infer<typeof ruleSchema>;
let calendarSync: Promise<unknown> = Promise.resolve();

const statusSchema = z.object({
  supported: z.boolean(), exact: z.boolean(), notifications: z.boolean(), fullscreen: z.boolean(), audible: z.boolean(), standaloneSupported: z.boolean().optional(), recurringSupported:z.boolean().optional(), followingSupported:z.boolean().optional(),
  backgroundWatch:z.object({enabled:z.boolean(),expiresAt:z.number().int(),lastCheckedAt:z.number().int(),scheduled:z.boolean(),connection:z.string().optional(),ids:z.array(z.string()).max(32).optional()}).optional(),
  lastOutcome: z.string().optional(), lastOutcomeAt: z.number().int().optional(),
  items: z.array(z.object({ id: z.uuid(), eventId: z.string().min(1).max(1024), start: z.number().int(), at: z.number().int(), ringing: z.boolean(), scheduled: z.boolean().optional(), label: z.string().min(1).max(100).optional(), recurrence:ruleSchema.optional(),nextAt:z.number().int().optional(),connectionId:z.uuid().optional() })).max(32)
});
export type EventAlarmStatus = z.infer<typeof statusSchema>;
type NativeEventAlarm = {
  eventAlarmStatus(owner: string): Promise<unknown>;
  addEventAlarm(owner: string, eventId: string, start: number, at: number): Promise<unknown>;
  addStandaloneAlarm?(owner: string, id: string, title: string, at: number): Promise<unknown>;
  addRecurringStandaloneAlarm?(owner:string,id:string,title:string,at:number,zone:string,time:string,days:number[]):Promise<unknown>;
  addFollowingCalendarAlarm?(owner:string,eventId:string,start:number,at:number,connectionId:string):Promise<unknown>;
  reconcileCalendarAlarm?(owner:string,id:string,start:number,at:number,connectionId:string,state:string,nextStart:number|null):Promise<boolean>;
  previewRecurringAlarmEdit?(owner:string,id:string,start:number,at:number,time:string,days:number[]):Promise<number>;
  editRecurringAlarm?(owner:string,id:string,start:number,at:number,time:string,days:number[],first:number):Promise<unknown>;
  cancelRecurringAlarm?(owner:string,id:string,start:number,at:number):Promise<unknown>;
  setCalendarAlarmWatch?(owner:string,enabled:boolean):Promise<void>;
  grantCalendarAlarmWatch?(owner:string,origin:string,connection:string,ids:string[],token:string,expiry:number):Promise<void>;
  clearCalendarAlarms?(owner: string): Promise<void>;
  cancelEventAlarm(owner: string, id: string): Promise<unknown>;
  clearEventAlarms(owner: string | null): Promise<void>;
  reconcileEventAlarms(owner: string | null): Promise<void>;
};
function native() {
  if (Platform.OS !== 'android') return null;
  try {
    const module = requireOptionalNativeModule<NativeEventAlarm>('BuddyAssistant');
    return typeof module?.eventAlarmStatus === 'function' ? module : null;
  } catch { return null; }
}
const unavailable: EventAlarmStatus = { supported: false, exact: false, notifications: false, fullscreen: false, audible: false, items: [] };
export const eventAlarm = {
  async status(owner: string) {
    const module = native();
    return module ? { ...statusSchema.parse(await module.eventAlarmStatus(owner)), standaloneSupported: typeof module.addStandaloneAlarm === 'function', recurringSupported:typeof module.addRecurringStandaloneAlarm==='function',followingSupported:typeof module.addFollowingCalendarAlarm==='function' && typeof module.reconcileCalendarAlarm==='function' } : unavailable;
  },
  async add(owner: string, eventId: string, start: string, minutes: number, connectionId?:string, current:()=>boolean=()=>true) {
    const module = native();
    if (!module) throw Error('Buddy alarms require the updated Android build.');
    const { event, at } = alarmTimes(start, minutes);
    const status = await this.status(owner);
    if (!status.exact || !status.notifications) throw Error('Enable exact alarms and Calendar alarm notifications in Android settings first.');
    if (!current()) throw Error('Alarm consent changed before device registration.');
    if (connectionId && (!z.uuid().safeParse(connectionId).success || !module.addFollowingCalendarAlarm || !module.reconcileCalendarAlarm)) throw Error('Calendar-following alarms are unavailable on this build.');
    const result = statusSchema.parse(connectionId
      ? await module.addFollowingCalendarAlarm!(owner,eventId,event,at,connectionId)
      : await module.addEventAlarm(owner, eventId, event, at));
    if (!result.items.some(item => item.eventId === eventId && item.start === event && item.at === at && item.connectionId === connectionId && item.scheduled === true && !item.ringing))
      throw Error('Alarm registration was not confirmed.');
    return { ...result, standaloneSupported: typeof module.addStandaloneAlarm === 'function', recurringSupported:typeof module.addRecurringStandaloneAlarm==='function',followingSupported:typeof module.addFollowingCalendarAlarm==='function' && typeof module.reconcileCalendarAlarm==='function' };
  },
  async addStandalone(owner: string, id: string, title: string, iso: string, rule?:RecurrenceRule, current:()=>boolean=()=>true) {
    const module = native();
    const at = Date.parse(iso);
    if (!module?.addStandaloneAlarm) throw Error('Standalone alarms require the updated Android APK.');
    if (!z.uuid().safeParse(id).success || !title.trim() || title !== title.trim() || title.length > 100 ||
        /[\p{Cc}\p{Cf}]/u.test(title) || !Number.isFinite(at) || at <= Date.now() || at - Date.now() > 30 * 86400000)
      throw Error('Choose a valid future reminder.');
    const status = await this.status(owner);
    if (!status.exact || !status.notifications || !status.audible) throw Error('Enable exact alarms and the alarm notification sound first.');
    if (!current()) throw Error('Alarm consent changed before device registration.');
    if (rule && (!module.addRecurringStandaloneAlarm || !ruleSchema.safeParse(rule).success)) throw Error('Recurring alarms are unavailable on this build.');
    const result = statusSchema.parse(rule
      ? await module.addRecurringStandaloneAlarm!(owner,id,title,at,rule.zone,rule.time,rule.days)
      : await module.addStandaloneAlarm(owner, id, title, at));
    if (!standaloneRegistration(result.items, id, title, at) || (rule && !result.items.some(item=>item.eventId==='buddy-reminder:'+id && item.recurrence?.time===rule.time && item.recurrence.zone===rule.zone && JSON.stringify(item.recurrence.days)===JSON.stringify(rule.days)))) throw Error('Alarm registration was not confirmed. Check Calendar & alarms.');
    return this.status(owner);
  },
  async refreshCalendar(owner:string, lookup:(connection:string,ids:string[])=>Promise<CalendarAlarmStatus>,current:()=>boolean) {
    const module=native();
    if (!module?.reconcileCalendarAlarm) return {changed:0,unavailable:0};
    const work=calendarSync.then(async()=>{
      if (!current()) return {changed:0,unavailable:0};
      const {items}=await this.status(owner);
      return reconcileFollowingAlarms(items,lookup,current,async (item,state,nextStart)=>{
        return module.reconcileCalendarAlarm!(owner,item.id,item.start,item.at,item.connectionId!,state,nextStart);
      });
    });
    calendarSync=work.catch(()=>undefined);
    return work;
  },
  async previewRecurringEdit(owner:string,item:EventAlarmStatus['items'][number],rule:RecurrenceRule){
    const module=native();
    if(!module?.previewRecurringAlarmEdit || !module.editRecurringAlarm || !ruleSchema.safeParse(rule).success)throw Error('Recurring alarm editing requires the updated Android build.');
    const first=await module.previewRecurringAlarmEdit(owner,item.id,item.start,item.at,rule.time,rule.days);
    return z.number().int().positive().parse(first);
  },
  async editRecurring(owner:string,item:EventAlarmStatus['items'][number],rule:RecurrenceRule,first:number){
    const module=native();
    if(!module?.editRecurringAlarm)throw Error('Recurring alarm editing unavailable.');
    return statusSchema.parse(await module.editRecurringAlarm(owner,item.id,item.start,item.at,rule.time,rule.days,first));
  },
  async cancelRecurring(owner:string,item:EventAlarmStatus['items'][number]){
    const module=native();
    if(!module?.cancelRecurringAlarm)throw Error('Recurring alarm cancellation unavailable.');
    return statusSchema.parse(await module.cancelRecurringAlarm(owner,item.id,item.start,item.at));
  },
  async setBackgroundWatch(owner:string,enabled:boolean){
    const module=native();
    if(!module?.setCalendarAlarmWatch || !module.grantCalendarAlarmWatch)throw Error('Background checking requires the updated Android build.');
    await module.setCalendarAlarmWatch(owner,enabled);
  },
  async renewBackgroundWatch(owner:string,api:Pick<BuddyApi,'calendarAlarmWatchGrant'>,current:()=>boolean){
    const module=native();
    if(!module?.grantCalendarAlarmWatch || !current())return;
    const status=await this.status(owner),watch=status.backgroundWatch;
    if(!watch?.enabled || !current())return;
    const bound=status.items.filter(item=>item.connectionId && !item.label);
    const connections=[...new Set(bound.map(item=>item.connectionId!))];
    if(connections.length!==1)return; // foreground reconciliation removes revoked/reconnected bindings
    const connection=connections[0]!,ids=[...new Set(bound.map(item=>item.eventId))].sort();
    if(watch.scheduled && watch.expiresAt>Date.now()+2*86400000 && watch.connection===connection &&
      JSON.stringify(watch.ids?.slice().sort())===JSON.stringify(ids))return;
    const grant=await api.calendarAlarmWatchGrant(connection,ids);
    if(!current())return;
    // Native rechecks owner, unlocked state, opt-in and exact set of existing followed events.
    await module.grantCalendarAlarmWatch(owner,grant.origin,connection,ids,grant.token,grant.expiresAt);
  },
  async clearCalendar(owner: string) {
    const module = native();
    if (module?.clearCalendarAlarms) await module.clearCalendarAlarms(owner);
    else if (module?.addStandaloneAlarm) throw Error('Calendar-only removal requires an updated APK. Standalone alarms were preserved.');
    else await module?.clearEventAlarms(owner);
  },
  async cancel(owner: string, id: string) {
    const module = native();
    if (!module) throw Error('Buddy alarm unavailable.');
    return { ...statusSchema.parse(await module.cancelEventAlarm(owner, id)), standaloneSupported: typeof module.addStandaloneAlarm === 'function', recurringSupported:typeof module.addRecurringStandaloneAlarm==='function',followingSupported:typeof module.addFollowingCalendarAlarm==='function' && typeof module.reconcileCalendarAlarm==='function' };
  },
  async clear(owner: string | null) { await native()?.clearEventAlarms(owner); },
  async reconcile(owner: string | null) { await native()?.reconcileEventAlarms(owner); },
  permission: briefingAlarm.permission
};

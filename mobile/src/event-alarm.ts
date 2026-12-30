import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import { z } from 'zod';
import { alarmTimes, standaloneRegistration } from './event-alarm-policy';
export { alarmTimes } from './event-alarm-policy';
import { briefingAlarm } from './briefing-alarm';

const statusSchema = z.object({
  supported: z.boolean(), exact: z.boolean(), notifications: z.boolean(), fullscreen: z.boolean(), audible: z.boolean(), standaloneSupported: z.boolean().optional(),
  lastOutcome: z.string().optional(), lastOutcomeAt: z.number().int().optional(),
  items: z.array(z.object({ id: z.uuid(), eventId: z.string().min(1).max(1024), start: z.number().int(), at: z.number().int(), ringing: z.boolean(), scheduled: z.boolean().optional(), label: z.string().min(1).max(100).optional() })).max(32)
});
export type EventAlarmStatus = z.infer<typeof statusSchema>;
type NativeEventAlarm = {
  eventAlarmStatus(owner: string): Promise<unknown>;
  addEventAlarm(owner: string, eventId: string, start: number, at: number): Promise<unknown>;
  addStandaloneAlarm?(owner: string, id: string, title: string, at: number): Promise<unknown>;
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
    return module ? { ...statusSchema.parse(await module.eventAlarmStatus(owner)), standaloneSupported: typeof module.addStandaloneAlarm === 'function' } : unavailable;
  },
  async add(owner: string, eventId: string, start: string, minutes: number) {
    const module = native();
    if (!module) throw Error('Buddy alarms require the updated Android build.');
    const { event, at } = alarmTimes(start, minutes);
    const status = await this.status(owner);
    if (!status.exact || !status.notifications) throw Error('Enable exact alarms and Calendar alarm notifications in Android settings first.');
    const result = statusSchema.parse(await module.addEventAlarm(owner, eventId, event, at));
    if (!result.items.some(item => item.eventId === eventId && item.start === event && item.at === at && item.scheduled === true && !item.ringing))
      throw Error('Alarm registration was not confirmed.');
    return { ...result, standaloneSupported: typeof module.addStandaloneAlarm === 'function' };
  },
  async addStandalone(owner: string, id: string, title: string, iso: string) {
    const module = native();
    const at = Date.parse(iso);
    if (!module?.addStandaloneAlarm) throw Error('Standalone alarms require the updated Android APK.');
    if (!z.uuid().safeParse(id).success || !title.trim() || title !== title.trim() || title.length > 100 ||
        /[\p{Cc}\p{Cf}]/u.test(title) || !Number.isFinite(at) || at <= Date.now() || at - Date.now() > 30 * 86400000)
      throw Error('Choose a valid future reminder.');
    const status = await this.status(owner);
    if (!status.exact || !status.notifications || !status.audible) throw Error('Enable exact alarms and the alarm notification sound first.');
    const result = statusSchema.parse(await module.addStandaloneAlarm(owner, id, title, at));
    if (!standaloneRegistration(result.items, id, title, at)) throw Error('Alarm registration was not confirmed. Check Calendar & alarms.');
    return { ...result, standaloneSupported: true };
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
    return { ...statusSchema.parse(await module.cancelEventAlarm(owner, id)), standaloneSupported: typeof module.addStandaloneAlarm === 'function' };
  },
  async clear(owner: string | null) { await native()?.clearEventAlarms(owner); },
  async reconcile(owner: string | null) { await native()?.reconcileEventAlarms(owner); },
  permission: briefingAlarm.permission
};

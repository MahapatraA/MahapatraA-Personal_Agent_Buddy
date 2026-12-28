import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import { z } from 'zod';
import { alarmTimes } from './event-alarm-policy';
export { alarmTimes } from './event-alarm-policy';
import { briefingAlarm } from './briefing-alarm';

const statusSchema = z.object({
  supported: z.boolean(), exact: z.boolean(), notifications: z.boolean(), fullscreen: z.boolean(), audible: z.boolean(),
  items: z.array(z.object({ id: z.uuid(), eventId: z.string().min(1).max(1024), start: z.number().int(), at: z.number().int(), ringing: z.boolean(), scheduled: z.boolean().optional() })).max(32)
});
export type EventAlarmStatus = z.infer<typeof statusSchema>;
type NativeEventAlarm = {
  eventAlarmStatus(owner: string): Promise<unknown>;
  addEventAlarm(owner: string, eventId: string, start: number, at: number): Promise<unknown>;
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
    return module ? statusSchema.parse(await module.eventAlarmStatus(owner)) : unavailable;
  },
  async add(owner: string, eventId: string, start: string, minutes: number) {
    const module = native();
    if (!module) throw Error('Buddy alarms require the updated Android build.');
    const { event, at } = alarmTimes(start, minutes);
    const status = await this.status(owner);
    if (!status.exact || !status.notifications) throw Error('Enable exact alarms and Calendar alarm notifications in Android settings first.');
    return statusSchema.parse(await module.addEventAlarm(owner, eventId, event, at));
  },
  async cancel(owner: string, id: string) {
    const module = native();
    if (!module) throw Error('Buddy alarm unavailable.');
    return statusSchema.parse(await module.cancelEventAlarm(owner, id));
  },
  async clear(owner: string | null) { await native()?.clearEventAlarms(owner); },
  async reconcile(owner: string | null) { await native()?.reconcileEventAlarms(owner); },
  permission: briefingAlarm.permission
};

import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import type { BriefingSettings } from './api';
import { AlarmReconciliation } from './alarm-reconciliation';
import { validAlarmInvitation } from './briefing-alarm-policy';
export { matchAlarmBriefing, type AlarmInvitation } from './briefing-alarm-policy';

export type AlarmStatus = { supported: boolean; enabled: boolean; exact: boolean; notifications: boolean; fullscreen: boolean; nextAt: number; audible: boolean; leaseExpired?: boolean; lastOutcome?: string; snoozeAt?: number };
type NativeAlarm = {
  briefingAlarmStatus(owner: string): Promise<AlarmStatus>;
  configureBriefingAlarm(owner: string, times: string[], zone: string, optIn: boolean): Promise<AlarmStatus>;
  clearBriefingAlarm(owner: string | null): Promise<void>;
  reconcileBriefingAlarm(owner: string | null): Promise<void>;
  briefingAlarmPermission(kind: 'exact' | 'fullscreen' | 'notifications'): Promise<void>;
  consumeBriefingAlarm(owner: string): Promise<unknown>;
};
function native() {
  if (Platform.OS !== 'android') return null;
  try {
    const module = requireOptionalNativeModule<NativeAlarm>('BuddyAssistant');
    return typeof module?.briefingAlarmStatus === 'function' ? module : null;
  } catch { return null; }
}
export const noAlarm: AlarmStatus = { supported: false, enabled: false, exact: false, notifications: false, fullscreen: false, nextAt: 0, audible: false };
const reconciliation = new AlarmReconciliation();
export const briefingAlarm = {
  readTicket: () => reconciliation.readTicket(),
  beginUpdate: () => reconciliation.beginUpdate(),
  async status(owner: string) { return await native()?.briefingAlarmStatus(owner) ?? noAlarm; },
  async sync(owner: string, settings: BriefingSettings, optIn = false, ticket: number | null = null) {
    const module = native();
    if (!module) return noAlarm;
    const apply = async () => {
      if (!settings.enabled) { await module.clearBriefingAlarm(owner); return module.briefingAlarmStatus(owner); }
      return module.configureBriefingAlarm(owner, settings.times ?? [settings.time], settings.timezone, optIn);
    };
    return optIn ? reconciliation.write(apply) : reconciliation.read(ticket, apply, () => module.briefingAlarmStatus(owner));
  },
  async refreshFromServer(owner: string, fetchSettings: () => Promise<BriefingSettings>, current: () => boolean) {
    if (!current() || !(await this.status(owner)).enabled || !current()) return;
    const ticket = this.readTicket();
    const settings = await fetchSettings();
    if (current()) await this.sync(owner, settings, false, ticket);
  },
  async clear(owner: string | null) { await reconciliation.write(async () => { await native()?.clearBriefingAlarm(owner); }); },
  async reconcile(owner: string | null) {
    const apply = async () => { await native()?.reconcileBriefingAlarm(owner); };
    if (owner === null) await reconciliation.write(apply);
    else await reconciliation.reconcile(apply);
  },
  async permission(kind: 'exact' | 'fullscreen' | 'notifications') {
    const module = native(); if (!module) throw Error('Native alarm unavailable');
    await module.briefingAlarmPermission(kind);
  },
  async consume(owner: string) {
    const value = await native()?.consumeBriefingAlarm(owner);
    return validAlarmInvitation(value) ? value : null;
  }
};

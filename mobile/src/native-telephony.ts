import { AppState, PermissionsAndroid, Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import type { CallerDevice, CallerStatus } from './caller-announcements';
import { isDialNumber, validContactName, validatedContacts } from './telephony';

type NativeTelephony = {
  findContacts(name: string): Promise<unknown>;
  openDialer(number: string): Promise<void>;
  callerStatus?(): Promise<unknown>;
  requestScreeningRole?(): Promise<void>;
  manageScreeningRole?(): Promise<void>;
  setCallerAnnouncements?(enabled: boolean): Promise<string | null>;
  addListener?(event: string, listener: (event: unknown) => void): { remove(): void };
};

function native(): NativeTelephony | null {
  if (Platform.OS !== 'android') return null;
  try { return requireOptionalNativeModule<NativeTelephony>('BuddyTelephony'); } catch { return null; }
}

export const telephony = {
  available: () => native() !== null,
  async requestContacts() {
    if (!native() || AppState.currentState !== 'active') return false;
    const permission = PermissionsAndroid.PERMISSIONS.READ_CONTACTS;
    if (await PermissionsAndroid.check(permission)) return AppState.currentState === 'active';
    if (AppState.currentState !== 'active') return false;
    return (await PermissionsAndroid.request(permission)) === PermissionsAndroid.RESULTS.GRANTED;
  },
  async findContacts(name: string) {
    const device = native();
    if (!device || !validContactName(name) || AppState.currentState !== 'active') throw Error('Contacts unavailable');
    return validatedContacts(await device.findContacts(name), name);
  },
  async openDialer(number: string) {
    const device = native();
    if (!device || !isDialNumber(number) || AppState.currentState !== 'active') throw Error('Dialer unavailable');
    await device.openDialer(number);
  }
};

function callerModule() {
  const device = native();
  if (!device || typeof device.callerStatus !== 'function' || typeof device.requestScreeningRole !== 'function' ||
      typeof device.manageScreeningRole !== 'function' || typeof device.setCallerAnnouncements !== 'function' ||
      typeof device.addListener !== 'function') return null;
  return device as Required<NativeTelephony>;
}

export const callerNative: CallerDevice = {
  available: () => callerModule() !== null,
  isForeground: () => AppState.currentState === 'active',
  async status() {
    const device = callerModule();
    if (!device) return { available: false, roleHeld: false, contactsGranted: false, nativeEnabled: false };
    const raw = await device.callerStatus();
    if (!raw || typeof raw !== 'object') throw Error('Invalid caller status');
    const state = raw as Partial<CallerStatus>;
    if (typeof state.available !== 'boolean' || typeof state.roleHeld !== 'boolean' || typeof state.contactsGranted !== 'boolean' || typeof state.nativeEnabled !== 'boolean') throw Error('Invalid caller status');
    return { available: state.available, roleHeld: state.roleHeld, contactsGranted: state.contactsGranted, nativeEnabled: state.nativeEnabled };
  },
  async requestRole() {
    const device = callerModule();
    if (!device || AppState.currentState !== 'active') throw Error('Caller screening unavailable');
    await device.requestScreeningRole();
  },
  async manageRole() {
    const device = callerModule();
    if (!device || AppState.currentState !== 'active') throw Error('Caller screening unavailable');
    await device.manageScreeningRole();
  },
  requestContacts: telephony.requestContacts,
  async setEnabled(enabled) {
    const device = callerModule();
    if (!device || (enabled && AppState.currentState !== 'active')) return null;
    const token = await device.setCallerAnnouncements(enabled);
    return typeof token === 'string' && token.length > 0 && token.length <= 80 ? token : null;
  },
  subscribe(listener) {
    const subscription = callerModule()?.addListener('callerAnnouncement', listener);
    return () => subscription?.remove();
  }
};

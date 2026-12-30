import { AppState, PermissionsAndroid, Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import type { IncomingCallDevice, CallStatus, CallResult } from './incoming-call-control';
import type { CallerRules } from './caller-rules';
import type { CallerDevice, CallerStatus } from './caller-announcements';
import { isDialNumber, validContactName, validatedContacts } from './telephony';

type NativeTelephony = {
  missedCallCapability?(): Promise<boolean>;
  missedCallStatus?(): Promise<unknown>;
  readMissedCalls?(from: number,to:number):Promise<unknown>;
  dialerPreviewAvailable?(): Promise<unknown>;
  openDialerPreview?(): Promise<void>;
  incomingCallStatus?(): Promise<unknown>;
  beginIncomingCallControl?(): Promise<unknown>;
  performIncomingCallControl?(token: string, action: string): Promise<unknown>;
  cancelIncomingCallControl?(token: string): Promise<void>;
  revokeIncomingVoice?(): Promise<void>;
  findContacts(name: string): Promise<unknown>;
  openDialer(number: string): Promise<void>;
  callerStatus?(): Promise<unknown>;
  requestScreeningRole?(): Promise<void>;
  callerWindowReady?(): Promise<boolean>;
  manageScreeningRole?(): Promise<void>;
  setCallerAnnouncements?(enabled: boolean): Promise<string | null>;
  setBackgroundCallerAnnouncements?(rules: string): Promise<unknown>;
  revokeCallerAnnouncement?(token: string): Promise<void>;
  addListener?(event: string, listener: (event: unknown) => void): { remove(): void };
};

function native(): NativeTelephony | null {
  if (Platform.OS !== 'android') return null;
  try { return requireOptionalNativeModule<NativeTelephony>('BuddyTelephony'); } catch { return null; }
}

export type MissedCallStatus='unsupported'|'candidateRequired'|'foregroundRequired'|'roleUnavailable'|'roleRequired'|'permissionRequired'|'available';
const callStatuses:MissedCallStatus[]=['unsupported','candidateRequired','foregroundRequired','roleUnavailable','roleRequired','permissionRequired','available'];
export const missedCallDevice = {
  async status():Promise<MissedCallStatus>{
    if(AppState.currentState!=='active')return 'foregroundRequired';
    const device=native();
    if(!device?.missedCallStatus)return 'unsupported';
    try{
      const status=await device.missedCallStatus();
      return AppState.currentState==='active'&&callStatuses.includes(status as MissedCallStatus)?status as MissedCallStatus:'foregroundRequired';
    }catch{return 'unsupported';}
  },
  async available() {
    const device = native();
    return !!device?.readMissedCalls && !!device.missedCallCapability && AppState.currentState === 'active' && await device.missedCallCapability();
  },
  async granted() { return await this.available()&&await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.READ_CALL_LOG); },
  async request() {
    if (!await this.available()) return false;
    const permission = PermissionsAndroid.PERMISSIONS.READ_CALL_LOG;
    if(!await PermissionsAndroid.check(permission)){
      if(await PermissionsAndroid.request(permission)!==PermissionsAndroid.RESULTS.GRANTED)return false;
    }
    return await this.granted();
  },
  async read(from:number,to:number) {
    const device = native();
    if (!device?.readMissedCalls || !await this.available()) return {status:'unavailable' as const};
    if (!await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.READ_CALL_LOG)) return {status:'denied' as const};
    try { const page=await device.readMissedCalls(from,to); return await this.granted()?{status:'available' as const,page}:{status:'unavailable' as const}; }
    catch { return {status:'unavailable' as const}; }
  }
};

export const telephony = {
  async revokeIncomingVoice() { await native()?.revokeIncomingVoice?.(); },
  available: () => native() !== null,
  async contactsGranted() {
    return native() !== null && AppState.currentState === 'active' &&
      await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.READ_CONTACTS);
  },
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
    const contacts = await device.findContacts(name);
    if (AppState.currentState !== 'active') throw Error('Contact lookup interrupted');
    return validatedContacts(contacts, name);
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
    return { available: state.available, roleHeld: state.roleHeld, contactsGranted: state.contactsGranted, nativeEnabled: state.nativeEnabled,
      ...(typeof state.dialerHeld === 'boolean' ? { dialerHeld: state.dialerHeld } : {}),
      ...(typeof state.screeningAvailable === 'boolean' ? { screeningAvailable: state.screeningAvailable } : {}),
      ...(typeof state.componentReady === 'boolean' ? { componentReady: state.componentReady } : {}),
      ...(state.backgroundSupported === true && typeof device.setBackgroundCallerAnnouncements === 'function' ? {
        backgroundSupported: true, phoneStateGranted: state.phoneStateGranted === true, backgroundEnabled: state.backgroundEnabled === true
      } : {}) };
  },
  async windowReady() {
    const device = callerModule();
    return AppState.currentState === 'active' && !!device &&
      (typeof device.callerWindowReady !== 'function' || await device.callerWindowReady() === true) &&
      AppState.currentState === 'active';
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
  async requestPhoneState() {
    if (!callerModule() || AppState.currentState !== 'active') return false;
    const permission = PermissionsAndroid.PERMISSIONS.READ_PHONE_STATE;
    if (await PermissionsAndroid.check(permission)) return AppState.currentState === 'active';
    if (AppState.currentState !== 'active') return false;
    return await PermissionsAndroid.request(permission) === PermissionsAndroid.RESULTS.GRANTED;
  },
  async enableBackground(rules: CallerRules) {
    const device = callerModule();
    if (typeof device?.setBackgroundCallerAnnouncements !== 'function' || AppState.currentState !== 'active') return null;
    const token = await device.setBackgroundCallerAnnouncements(JSON.stringify(rules));
    return typeof token === 'string' && token.length > 0 && token.length <= 80 ? token : null;
  },
  async revoke(token) {
    const device = callerModule();
    if (typeof device?.revokeCallerAnnouncement === 'function') await device.revokeCallerAnnouncement(token);
  },
  subscribe(listener) {
    const subscription = callerModule()?.addListener('callerAnnouncement', listener);
    return () => subscription?.remove();
  }
};

function controlModule() {
  const device = native();
  if (!device || typeof device.incomingCallStatus !== 'function' ||
      typeof device.beginIncomingCallControl !== 'function' ||
      typeof device.performIncomingCallControl !== 'function' ||
      typeof device.cancelIncomingCallControl !== 'function') return null;
  return device as Required<NativeTelephony>;
}
const statuses: CallStatus[] = ['integrationPending', 'roleRequired', 'unavailable', 'noRingingCall', 'ringing'];
const results: CallResult[] = ['requested', 'stale', 'unavailable', 'unknown'];
const validToken = (token: unknown): token is string => typeof token === 'string' && /^[a-f0-9-]{36}$/.test(token);
export const incomingCallNative: IncomingCallDevice = {
  isForeground: () => AppState.currentState === 'active',
  async status() {
    const state = await controlModule()?.incomingCallStatus();
    return statuses.includes(state as CallStatus) ? state as CallStatus : 'unavailable';
  },
  async begin() {
    const device = controlModule();
    if (!device || AppState.currentState !== 'active') return null;
    const raw = await device.beginIncomingCallControl();
    if (!raw || typeof raw !== 'object') return null;
    const { token, expiresAt } = raw as { token?: unknown; expiresAt?: unknown };
    if (!validToken(token) || typeof expiresAt !== 'number' || !Number.isFinite(expiresAt) ||
        expiresAt <= Date.now() || expiresAt > Date.now() + 16000 || AppState.currentState !== 'active') {
      if (validToken(token)) await device.cancelIncomingCallControl(token);
      return null;
    }
    return { token, expiresAt };
  },
  async perform(token, action) {
    const device = controlModule();
    if (!device || !validToken(token) || !['answer', 'reject'].includes(action) || AppState.currentState !== 'active') return 'unavailable';
    const result = await device.performIncomingCallControl(token, action);
    return results.includes(result as CallResult) ? result as CallResult : 'unknown';
  },
  async cancel(token) {
    if (validToken(token)) await controlModule()?.cancelIncomingCallControl(token);
  }
};

export const dialerPreview = {
  async available() {
    const device = native();
    return typeof device?.openDialerPreview === 'function' &&
      typeof device?.dialerPreviewAvailable === 'function' &&
      await device.dialerPreviewAvailable() === true;
  },
  async open() {
    const device = native();
    if (AppState.currentState !== 'active' || !device?.openDialerPreview ||
        !device.dialerPreviewAvailable || await device.dialerPreviewAvailable() !== true ||
        AppState.currentState !== 'active') throw Error('Phone preview unavailable');
    await device.openDialerPreview();
  }
};

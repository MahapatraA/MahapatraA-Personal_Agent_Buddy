import { AppState, PermissionsAndroid, Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import { isDialNumber, validContactName, validatedContacts } from './telephony';

type NativeTelephony = {
  findContacts(name: string): Promise<unknown>;
  openDialer(number: string): Promise<void>;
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

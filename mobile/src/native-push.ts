import { PermissionsAndroid, Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import type { PushNative, PushStorage } from './push-manager';

type MessagingModule = typeof import('@react-native-firebase/messaging');
// Load only when invoked; Expo Go and non-Firebase builds keep the rest of Buddy usable.
function messaging() {
  const sdk = require('@react-native-firebase/messaging') as MessagingModule;
  return { sdk, instance: sdk.getMessaging() };
}
const ownerKey = 'buddy.push.owner.v1';
const storageOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
export function createPushStorage(userId: string): PushStorage {
  const installationKey = 'buddy.push.installation.v1.' + userId;
  return {
  async installationId() {
    const found = await SecureStore.getItemAsync(installationKey);
    if (found) return found;
    const id = Crypto.randomUUID();
    await SecureStore.setItemAsync(installationKey, id, storageOptions);
    return id;
  },
  owner: () => SecureStore.getItemAsync(ownerKey),
  setOwner: userId => userId === null ? SecureStore.deleteItemAsync(ownerKey) : SecureStore.setItemAsync(ownerKey, userId, storageOptions)
  };
}
export const pushNative: PushNative = {
  platform: Platform.OS === 'ios' ? 'ios' : 'android',
  available() {
    if (Platform.OS !== 'android' && Platform.OS !== 'ios') return false;
    try { messaging(); return true; } catch { return false; }
  },
  async permission(prompt) {
    if (Platform.OS === 'android') {
      if (Number(Platform.Version) < 33) return true;
      const permission = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
      return prompt ? await PermissionsAndroid.request(permission) === PermissionsAndroid.RESULTS.GRANTED : PermissionsAndroid.check(permission);
    }
    const { sdk, instance } = messaging();
    const status = prompt ? await sdk.requestPermission(instance) : await sdk.hasPermission(instance);
    return status === sdk.AuthorizationStatus.AUTHORIZED || status === sdk.AuthorizationStatus.PROVISIONAL;
  },
  async token() {
    const { sdk, instance } = messaging();
    if (Platform.OS === 'ios') await sdk.registerDeviceForRemoteMessages(instance);
    await sdk.setAutoInitEnabled(instance, true);
    return sdk.getToken(instance);
  },
  async stop() {
    const { sdk, instance } = messaging();
    let failure = false;
    try { await sdk.setAutoInitEnabled(instance, false); } catch { failure = true; }
    try { await sdk.deleteToken(instance); } catch { failure = true; }
    if (Platform.OS === 'ios') {
      try { await sdk.unregisterDeviceForRemoteMessages(instance); } catch { failure = true; }
    }
    if (failure) throw Error('Local notification shutdown could not be confirmed.');
  },
  subscribe(refresh, message) {
    const { sdk, instance } = messaging();
    const offRefresh = sdk.onTokenRefresh(instance, refresh);
    const offMessage = sdk.onMessage(instance, () => message());
    return () => { offRefresh(); offMessage(); };
  }
};

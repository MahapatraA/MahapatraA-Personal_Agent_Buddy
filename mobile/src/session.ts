import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { BuddyApi, validateBaseUrl, type TokenStore } from './api';
const key = 'buddy.refresh.v1';
const store: TokenStore = {
  read: () => SecureStore.getItemAsync(key),
  write: token => SecureStore.setItemAsync(key, token, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }),
  clear: () => SecureStore.deleteItemAsync(key)
};
export function createApi(onExpired: () => void, beforeSignIn: () => Promise<void>) {
  return new BuddyApi(validateBaseUrl(process.env.EXPO_PUBLIC_API_URL ?? '', __DEV__), store, onExpired, fetch, beforeSignIn, Crypto.randomUUID);
}

const preferencesKey = 'buddy.preferences.v1';
export const preferenceStorage = {
  read: () => SecureStore.getItemAsync(preferencesKey),
  write: (value: string) => SecureStore.setItemAsync(preferencesKey, value, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }),
  clear: () => SecureStore.deleteItemAsync(preferencesKey)
};
export function preferenceOrigin() {
  try { return validateBaseUrl(process.env.EXPO_PUBLIC_API_URL ?? '', __DEV__); }
  catch { return ''; }
}

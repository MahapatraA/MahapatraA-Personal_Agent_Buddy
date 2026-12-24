import * as SecureStore from 'expo-secure-store';
import { BuddyApi, validateBaseUrl, type TokenStore } from './api';
const key = 'buddy.refresh.v1';
const store: TokenStore = {
  read: () => SecureStore.getItemAsync(key),
  write: token => SecureStore.setItemAsync(key, token, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }),
  clear: () => SecureStore.deleteItemAsync(key)
};
export function createApi(onExpired: () => void) {
  return new BuddyApi(validateBaseUrl(process.env.EXPO_PUBLIC_API_URL ?? '', __DEV__), store, onExpired);
}

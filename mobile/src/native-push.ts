import { AppState, PermissionsAndroid, Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import { requireOptionalNativeModule } from 'expo';
import type { PushNative, PushStorage, PushChannels, PushDisplay, PushReceipt } from './push-manager';

type MessagingModule = typeof import('@react-native-firebase/messaging');
// Load only when invoked; Expo Go and non-Firebase builds keep the rest of Buddy usable.
function messaging() {
  const sdk = require('@react-native-firebase/messaging') as MessagingModule;
  return { sdk, instance: sdk.getMessaging() };
}
type ReceiptModule = {
  configurePushReceipts?: (id: string, binding: string) => Promise<void>;
  clearPushReceipts?: () => Promise<void>;
  addListener?: (event: string, callback: () => void) => { remove(): void };
  consumeTrackedPushOpen?: (id: string) => Promise<PushReceipt | null>;
  pushReceiptHistory?: (id: string) => Promise<PushReceipt[]>;
  receiveTrackedPush?: (binding: string, id: string, kind: string, expiresAt: string, testId: string | null) => Promise<PushReceipt | null>;
};
function receiptModule() { return requireOptionalNativeModule<ReceiptModule>('BuddyAssistant'); }
async function trackedReceipt(data: Record<string, unknown> | undefined) {
  if (Platform.OS !== 'android' || !data || typeof data.binding !== 'string' || typeof data.deliveryId !== 'string' ||
      typeof data.kind !== 'string' || typeof data.expiresAt !== 'string' || (data.testId !== undefined && typeof data.testId !== 'string')) return null;
  // The native main-queue gate is authoritative; no session restore, API call or LLM in headless execution.
  return await receiptModule()?.receiveTrackedPush?.(data.binding, data.deliveryId, data.kind, data.expiresAt, data.testId ?? null) ?? null;
}
export function registerBackgroundPushHandler() {
  if (Platform.OS !== 'android') return;
  try {
    const { sdk, instance } = messaging();
    sdk.setBackgroundMessageHandler(instance, async event => {
      if (event.data?.binding !== undefined) await trackedReceipt(event.data).catch(() => null);
    });
  } catch { /* Non-Firebase or older build; ordinary system notification behavior remains. */ }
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
  async channels() {
    if (Platform.OS !== 'android') return null;
    const helper = requireOptionalNativeModule<{ notificationChannelsStatus?: () => Promise<PushChannels> }>('BuddyAssistant');
    return await helper?.notificationChannelsStatus?.() ?? null;
  },
  tracked: () => Platform.OS === 'android' && !!receiptModule()?.receiveTrackedPush && !!receiptModule()?.configurePushReceipts,
  async configureReceipts(id, binding) { await receiptModule()?.configurePushReceipts?.(id, binding); },
  async clearReceipts() { await receiptModule()?.clearPushReceipts?.(); },
  async consumeOpened(id) { return await receiptModule()?.consumeTrackedPushOpen?.(id) ?? null; },
  async receiptHistory(id) { return await receiptModule()?.pushReceiptHistory?.(id) ?? []; },
  testId: () => Crypto.randomUUID(),
  async localTest(briefing) {
    const helper = requireOptionalNativeModule<{ postLocalNotificationTest?: (briefing: boolean) => Promise<boolean> }>('BuddyAssistant');
    if (!helper?.postLocalNotificationTest) throw Error('Local test requires the updated Android build.');
    return helper.postLocalNotificationTest(briefing);
  },
  async token(replace = false) {
    const { sdk, instance } = messaging();
    if (Platform.OS === 'android') {
      const helper = requireOptionalNativeModule<{ ensureNotificationChannels?: () => Promise<boolean> }>('BuddyAssistant');
      if (helper?.ensureNotificationChannels && !await helper.ensureNotificationChannels()) throw Error('Notifications are blocked in Android settings.');
    }
    if (Platform.OS === 'ios') await sdk.registerDeviceForRemoteMessages(instance);
    await sdk.setAutoInitEnabled(instance, true);
    if (replace) await sdk.deleteToken(instance);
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
    const offEntry = Platform.OS === 'android' ? receiptModule()?.addListener?.('entryAvailable', refresh) : undefined;
    let subscribed = true;
    const seen = new Set<string>();
    const deliver = (event: { messageId?: string; sentTime?: number; data?: Record<string, unknown> }, opened: boolean) => {
      if (!subscribed) return;
      // A tracked data message is never handled by the legacy posting path.
      if (event.data?.binding !== undefined || event.data?.deliveryId !== undefined) {
        if (!opened) void trackedReceipt(event.data).then(receipt => {
          if (subscribed && receipt) message({ kind: receipt.kind, testId: receipt.testId, display: receipt.display, opened: false });
        }).catch(() => undefined);
        return;
      }
      const testId = event.data?.kind === 'test' && typeof event.data.testId === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(event.data.testId) ? event.data.testId : undefined;
      const supplied = event.data?.kind;
      const kind = testId ? 'test' : supplied === 'briefing_voice' || supplied === 'briefing' || supplied === 'reminder' ? supplied : 'update';
      if (kind !== 'update' && (!event.sentTime || Date.now() - event.sentTime > 300000 || event.sentTime > Date.now() + 60000)) return;
      if (event.messageId && seen.has(event.messageId)) return;
      if (event.messageId) { if (seen.size >= 100) seen.clear(); seen.add(event.messageId); }
      const dispatch = (display: PushDisplay) => { if (subscribed) message({ kind, opened, testId, display }); };
      if (!opened && Platform.OS === 'android' && AppState.currentState === 'active') {
        try {
          const helper = requireOptionalNativeModule<{ postForegroundNotification?: (briefing: boolean) => Promise<boolean>; postPushTestNotification?: () => Promise<boolean>; postScheduledNotification?: (kind: 'briefing' | 'reminder') => Promise<boolean> }>('BuddyAssistant');
          const posted = kind === 'test' ? helper?.postPushTestNotification?.()
            : kind === 'briefing' || kind === 'reminder' ? (helper?.postScheduledNotification?.(kind) ?? helper?.postForegroundNotification?.(false))
            : helper?.postForegroundNotification?.(kind === 'briefing_voice');
          if (posted) {
            void posted.then(ok => dispatch(ok ? 'posted' : 'blocked'), () => dispatch('unavailable'));
            return;
          }
        } catch { /* Receipt is still observable. */ }
        dispatch('unavailable');
      } else dispatch(opened ? 'system_opened' : 'unknown');
    };
    const offMessage = sdk.onMessage(instance, event => deliver(event, false));
    const offOpened = sdk.onNotificationOpenedApp(instance, event => deliver(event, true));
    void sdk.getInitialNotification(instance).then(event => { if (event) deliver(event, true); }).catch(() => undefined);
    return () => { subscribed = false; offEntry?.remove(); offRefresh(); offMessage(); offOpened(); };
  }
};

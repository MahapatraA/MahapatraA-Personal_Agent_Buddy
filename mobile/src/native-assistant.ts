import type { PrivateVoiceScope } from "./api";
import { AppState, Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';

type NativeAssistant = {
  status(): Promise<unknown>;
  handsFreeWakeStatus?(owner: string): Promise<unknown>;
  armHandsFreeWake?(owner: string, chargingOnly: boolean, language: string): Promise<boolean>;
  armExtendedHandsFreeWake?(owner: string, chargingOnly: boolean, language: string, minutes: number, autoVoice: boolean): Promise<boolean>;
  consumePrivateVoiceDraft?(owner: string): Promise<unknown>;
  consumeEntryMode?(owner: string): Promise<unknown>;
  armPublicVoiceWake?(owner: string, chargingOnly: boolean, language: string, origin: string, token: string): Promise<boolean>;
  armPersistentPublicVoiceWake?(owner: string, chargingOnly: boolean, language: string, origin: string, token: string, minutes: number): Promise<boolean>;
  supportsPrivateAlarmEdits?(): boolean;
  revokePrivateAlarmEdits?(owner: string): Promise<void>;
  revokePrivateMemory?(owner: string): Promise<void>;
  preparePrivateVoice?(owner: string, scopes: PrivateVoiceScope[]): Promise<{ id: string; publicKey: string } | null>;
  discardPrivateVoice?(owner: string, id: string): Promise<void>;
  armPrivateVoiceWake?(owner: string, chargingOnly: boolean, language: string, origin: string, token: string, minutes: number, autoRearm: boolean, config: { id: string; scopes: number }): Promise<boolean>;
  armToolVoiceWake?(owner: string, chargingOnly: boolean, language: string, origin: string, token: string, minutes: number, autoRearm: boolean, scopes: number): Promise<boolean>;
  resumeHandsFreeWake?(owner: string): Promise<boolean>;
  stopHandsFreeWake?(): Promise<void>;
  reconcileHandsFreeWake?(owner: string | null): Promise<void>;
  voiceWindowReady?(requireMainFocus: boolean): Promise<boolean>;
  consumeEntry(): Promise<unknown>;
  requestAssistantRole(): Promise<void>;
  manageAssistantRole(): Promise<void>;
  requestTile(): Promise<void>;
  startChargingMode(): Promise<unknown>;
  stopChargingMode(token: string): Promise<void>;
  addListener(event: string, callback: (event: unknown) => void): { remove(): void };
};
function native() {
  if (Platform.OS !== 'android') return null;
  try { return requireOptionalNativeModule<NativeAssistant>('BuddyAssistant'); } catch { return null; }
}
export type AssistantStatus = { available: boolean; roleAvailable: boolean; roleHeld: boolean; voiceInteractionSelected?: boolean; tilePromptAvailable: boolean; plugged: boolean; unlocked: boolean };
const unavailable: AssistantStatus = { available: false, roleAvailable: false, roleHeld: false, tilePromptAvailable: false, plugged: false, unlocked: false };
const foreground = () => AppState.currentState === 'active';
const tokenValid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f-]{36}$/.test(value);
export type WakeStatus = { supported: boolean; microphone: boolean; notifications: boolean; phase: string; reason: string; remainingSeconds: number; chargingOnly: boolean; extended?: boolean; engine?: string; publicVoiceSupported?: boolean; persistentVoiceSupported?: boolean; lockedToolsSupported?: boolean; lockedRemindersSupported?: boolean; lockedCallsSupported?: boolean; autoRearm?: boolean; manufacturer?: string; batterySaver?: boolean; batteryPercent?: number; microphoneMuted?: boolean; batteryUnrestricted?: boolean; releasing?: boolean };
export const assistantNative = {
  async wakeStatus(owner: string): Promise<WakeStatus | null> {
    try {
      const raw = await native()?.handsFreeWakeStatus?.(owner);
      if (!raw || typeof raw !== 'object') return null;
      const r = raw as Partial<WakeStatus>;
      if (typeof r.supported !== 'boolean' || typeof r.microphone !== 'boolean' || typeof r.notifications !== 'boolean' ||
        typeof r.phase !== 'string' || typeof r.reason !== 'string' || typeof r.remainingSeconds !== 'number' ||
        !Number.isFinite(r.remainingSeconds) || typeof r.chargingOnly !== 'boolean') return null;
      return r as WakeStatus;
    } catch { return null; }
  },
  async armWake(owner: string, chargingOnly: boolean, language: string, minutes = 15, autoVoice = false) {
    const device = native();
    if (!foreground() || !device) return false;
    if (device.armExtendedHandsFreeWake) return await device.armExtendedHandsFreeWake(owner, chargingOnly, language, minutes, autoVoice) === true;
    return minutes === 15 && !autoVoice && await device.armHandsFreeWake?.(owner, chargingOnly, language) === true;
  },
  privateAlarmEditsSupported: () => native()?.supportsPrivateAlarmEdits?.() === true,
  privateVoiceSupported: () => typeof native()?.preparePrivateVoice === "function" && typeof native()?.armPrivateVoiceWake === "function",
  async preparePrivateVoice(owner: string, scopes: PrivateVoiceScope[]) {
    return foreground() ? await native()?.preparePrivateVoice?.(owner, scopes) ?? null : null;
  },
  async discardPrivateVoice(owner: string, id: string) { await native()?.discardPrivateVoice?.(owner, id); },
  async armPublicVoiceWake(owner: string, chargingOnly: boolean, language: string, grant: { origin: string; token: string }, minutes = 15, autoRearm = false, scopes = 0, privateKeyId?: string) {
    const device = native();
    if (privateKeyId) return foreground() && await device?.armPrivateVoiceWake?.(owner, chargingOnly, language, grant.origin, grant.token, minutes, autoRearm, { id: privateKeyId, scopes }) === true;
    if (scopes !== 0) return foreground() && await device?.armToolVoiceWake?.(owner, chargingOnly, language, grant.origin, grant.token, minutes, autoRearm, scopes) === true;
    if (autoRearm) return foreground() && await device?.armPersistentPublicVoiceWake?.(owner, chargingOnly, language, grant.origin, grant.token, minutes) === true;
    return foreground() && await device?.armPublicVoiceWake?.(owner, chargingOnly, language, grant.origin, grant.token) === true;
  },
  async resumeWake(owner: string) {
    return foreground() && await native()?.resumeHandsFreeWake?.(owner) === true;
  },
  async privateVoiceDraft(owner: string): Promise<string | null> {
    if (!foreground()) return null;
    const value = await native()?.consumePrivateVoiceDraft?.(owner);
    return foreground() && typeof value === 'string' && value.trim().length > 0 && value.length <= 350 && !/[\x00-\x1f\x7f]/.test(value) ? value : null;
  },
  async entryMode(owner: string): Promise<'voice' | 'handsfree' | 'none'> {
    if (!foreground()) return 'none';
    const device = native();
    if (!device) return 'none';
    const result = device.consumeEntryMode ? await device.consumeEntryMode(owner) :
      await device.consumeEntry() === true ? 'handsfree' : 'none';
    return foreground() && (result === 'voice' || result === 'handsfree') ? result : 'none';
  },
  async revokePrivateAlarmEdits(owner: string) { await native()?.revokePrivateAlarmEdits?.(owner); },
  async revokePrivateMemory(owner:string) { await native()?.revokePrivateMemory?.(owner); },
  async stopWake() { await native()?.stopHandsFreeWake?.(); },
  async reconcileWake(owner: string | null) { await native()?.reconcileHandsFreeWake?.(owner); },
  available: () => native() !== null,
  async voiceWindowReady(requireMainFocus = true) {
    if (!foreground()) return false;
    const device = native();
    if (Platform.OS !== 'android') return true;
    // Older native builds keep manual foreground voice available.
    return device?.voiceWindowReady ? await device.voiceWindowReady(requireMainFocus) === true && foreground() : foreground();
  },
  async status(): Promise<AssistantStatus> {
    try {
      const device = native();
      if (!device || !foreground()) return unavailable;
      const raw = await device.status();
      if (!raw || typeof raw !== 'object' || !foreground()) return unavailable;
      const { roleAvailable, roleHeld, voiceInteractionSelected, tilePromptAvailable, plugged, unlocked } = raw as Partial<AssistantStatus>;
      if ([roleAvailable, roleHeld, tilePromptAvailable, plugged, unlocked].some(v => typeof v !== 'boolean')) return unavailable;
      return { available: true, roleAvailable: !!roleAvailable, roleHeld: !!roleHeld, voiceInteractionSelected: voiceInteractionSelected === true, tilePromptAvailable: !!tilePromptAvailable, plugged: !!plugged, unlocked: !!unlocked };
    } catch { return unavailable; }
  },
  async consumeEntry() { return foreground() && await native()?.consumeEntry() === true && foreground(); },
  async requestRole() {
    const device = native(); if (!device || !foreground()) throw Error('Assistant unavailable');
    await device.requestAssistantRole();
  },
  async manageRole() {
    const device = native(); if (!device || !foreground()) throw Error('Assistant unavailable');
    await device.manageAssistantRole();
  },
  async requestTile() {
    const device = native(); if (!device || !foreground()) throw Error('Tile unavailable');
    await device.requestTile();
  },
  async startCharging() {
    const device = native(); if (!device || !foreground()) return null;
    const token = await device.startChargingMode();
    if (!tokenValid(token)) return null;
    if (!foreground()) { await device.stopChargingMode(token); return null; }
    return token;
  },
  async stopCharging(token: string) {
    const device = native();
    if (!device || !tokenValid(token)) throw Error('Native stop unavailable');
    await device.stopChargingMode(token);
  },
  onEntry(callback: () => void) {
    const sub = native()?.addListener('entryAvailable', callback);
    return () => sub?.remove();
  },
  onChargingEnded(callback: (token: string, reason: string) => void) {
    const sub = native()?.addListener('chargingEnded', event => {
      if (!event || typeof event !== 'object') return;
      const { token, reason } = event as { token?: unknown; reason?: unknown };
      if (tokenValid(token) && typeof reason === 'string') callback(token, reason);
    });
    return () => sub?.remove();
  }
};

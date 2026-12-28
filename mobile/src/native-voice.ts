import { AppState, Platform } from 'react-native';
import { VoiceController, isSystemRecognition, type VoiceDevice } from './voice';

type RecognitionModule = typeof import('expo-speech-recognition');
type SpeechModule = typeof import('expo-speech');
// Lazy native loading keeps text chat usable in Expo Go and unsupported runtimes.
const recognizer = () => (require('expo-speech-recognition') as RecognitionModule).ExpoSpeechRecognitionModule;
const speech = () => require('expo-speech') as SpeechModule;
import { englishLocale } from './voice-locale';
import { assistantNative } from './native-assistant';
import { waitForVoiceWindow } from './voice-window';
let locale = 'en-US';
let localeCheckedUntil = 0;
let localeGeneration = 0;
let preferredLocale: string | null = null;
export function setVoiceLanguage(language: 'device' | 'en-IN' | 'en-US' | 'en-GB') {
  const value = language === 'device' ? null : language;
  if (value !== preferredLocale) { preferredLocale = value; localeCheckedUntil = 0; localeGeneration++; }
}
const preferredEnglish = () => preferredLocale ?? Intl.DateTimeFormat().resolvedOptions().locale;
export type VoiceCapabilities = { offline: boolean; system: boolean; microphone: boolean; language: string };
export async function voiceCapabilities(): Promise<VoiceCapabilities> {
  let microphone = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const permission = await Promise.race([
      Platform.OS === 'ios' ? recognizer().getPermissionsAsync() : recognizer().getMicrophonePermissionsAsync(),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 2500); })
    ]);
    microphone = permission?.granted === true;
  } catch { /* unavailable */ } finally { clearTimeout(timer); }
  return { offline: device.canDictate(), system: device.canDictate('network'), microphone,
    language: preferredLocale ?? (localeCheckedUntil > Date.now() ? locale : englishLocale([], preferredEnglish())) };
}
const device: VoiceDevice = {
  requiresReadyEvent: true,
  // The interactive briefing intentionally listens inside its own visible modal.
  // Chat capture requires the main window; briefing still requires an unlocked,
  // foreground activity and its separately authorized, revocable session.
  waitForWindow: (current, purpose) => waitForVoiceWindow(current, () => assistantNative.voiceWindowReady(purpose !== 'briefing' && purpose !== 'briefing-network')),
  canDictate(purpose) {
    if (isSystemRecognition(purpose)) { try { return Platform.OS === 'android' && recognizer().isRecognitionAvailable(); } catch { return false; } }
    // This package only selects Android's dedicated on-device recognizer on API 33+.
    if (Platform.OS !== 'ios' && (Platform.OS !== 'android' || Number(Platform.Version) < 33)) return false;
    try { return recognizer().supportsOnDeviceRecognition() && (Platform.OS === 'android' || recognizer().isRecognitionAvailable()); } catch { return false; }
  },
  async requestMicrophone() { return (await (Platform.OS === 'ios' ? recognizer().requestPermissionsAsync() : recognizer().requestMicrophonePermissionsAsync())).granted; },
  async microphoneGranted() { return (await (Platform.OS === 'ios' ? recognizer().getPermissionsAsync() : recognizer().getMicrophonePermissionsAsync())).granted; },
  isForeground: () => AppState.currentState === 'active',
  listen(events) {
    const native = recognizer();
    const subscriptions: { remove(): void }[] = [];
    const off = () => { subscriptions.forEach(subscription => subscription.remove()); };
    try {
      subscriptions.push(native.addListener('start', events.ready));
      // Android recognizers may emit speechstart without a separate onReadyForSpeech.
      // Actual detected speech is also proof of readiness; audio allocation alone is not.
      subscriptions.push(native.addListener('speechstart', events.ready));
      subscriptions.push(native.addListener('result', event => { if (event.isFinal) events.result(event.results[0]?.transcript ?? ''); }));
      subscriptions.push(native.addListener('error', event => events.error(event.error)));
      subscriptions.push(native.addListener('end', events.end));
      return off;
    } catch (error) { off(); throw error; }
  },
  async prepare(purpose) {
    if (isSystemRecognition(purpose)) return;
    if (localeCheckedUntil > Date.now()) return;
    // Explicit language selection avoids a separate service probe on every capture.
    if (preferredLocale) { locale = preferredLocale; localeCheckedUntil = Date.now() + 5 * 60000; return; }
    localeCheckedUntil = 0;
    const generation = ++localeGeneration;
    const preferred = preferredEnglish();
    locale = englishLocale([], preferred);
    if (Platform.OS === 'android') {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        const result = await Promise.race([recognizer().getSupportedLocales({}), new Promise<null>(resolve => { timeout = setTimeout(() => resolve(null), 2500); })]);
        if (generation === localeGeneration && result) {
          locale = englishLocale(result.installedLocales, preferred);
          localeCheckedUntil = Date.now() + 5 * 60000;
        }
      } catch { /* Try device English if the recognizer cannot report installed models. */ }
      finally {
        clearTimeout(timeout);
        // Retry a failed or hung locale probe later; avoid repeated native calls
        // on successive conversational turns. A language change invalidates it.
        if (generation === localeGeneration && !localeCheckedUntil) localeCheckedUntil = Date.now() + 30000;
      }
    } else localeCheckedUntil = Date.now() + 5 * 60000;
  },
  start(purpose) { recognizer().start({ lang: isSystemRecognition(purpose) ? englishLocale([], preferredEnglish()) : preferredLocale ?? locale, requiresOnDeviceRecognition: !isSystemRecognition(purpose), continuous: false, interimResults: false, recordingOptions: { persist: false } }); },
  stop: () => recognizer().stop(),
  abort: () => recognizer().abort(),
  async recognitionIdle() { return await recognizer().getStateAsync() === 'inactive'; },
  speechLimit: () => speech().maxSpeechInputLength,
  speak: (text, done, error) => speech().speak(text, { onDone: done, onStopped: error, onError: error }),
  stopSpeaking: () => speech().stop()
};
// Single shared native session, including during navigation and teardown.
export const voice = new VoiceController(device);

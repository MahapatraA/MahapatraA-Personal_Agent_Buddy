import { AppState, Platform } from 'react-native';
import { VoiceController, type VoiceDevice } from './voice';

type RecognitionModule = typeof import('expo-speech-recognition');
type SpeechModule = typeof import('expo-speech');
// Lazy native loading keeps text chat usable in Expo Go and unsupported runtimes.
const recognizer = () => (require('expo-speech-recognition') as RecognitionModule).ExpoSpeechRecognitionModule;
const speech = () => require('expo-speech') as SpeechModule;
import { englishLocale } from './voice-locale';
let locale = 'en-US';
let localeChecked = false;
const device: VoiceDevice = {
  canDictate(purpose) {
    if (purpose === 'network') { try { return Platform.OS === 'android' && recognizer().isRecognitionAvailable(); } catch { return false; } }
    // This package only selects Android's dedicated on-device recognizer on API 33+.
    if (Platform.OS !== 'ios' && (Platform.OS !== 'android' || Number(Platform.Version) < 33)) return false;
    try { return recognizer().supportsOnDeviceRecognition() && recognizer().isRecognitionAvailable(); } catch { return false; }
  },
  async requestMicrophone() { return (await recognizer().requestMicrophonePermissionsAsync()).granted; },
  async microphoneGranted() { return (await recognizer().getMicrophonePermissionsAsync()).granted; },
  isForeground: () => AppState.currentState === 'active',
  listen(events) {
    const native = recognizer();
    const subscriptions: { remove(): void }[] = [];
    const off = () => { subscriptions.forEach(subscription => subscription.remove()); };
    try {
      subscriptions.push(native.addListener('result', event => { if (event.isFinal) events.result(event.results[0]?.transcript ?? ''); }));
      subscriptions.push(native.addListener('error', event => events.error(event.error)));
      subscriptions.push(native.addListener('end', events.end));
      return off;
    } catch (error) { off(); throw error; }
  },
  async prepare(purpose) {
    if (purpose === 'network') return;
    if (localeChecked) return;
    const preferred = Intl.DateTimeFormat().resolvedOptions().locale;
    locale = englishLocale([], preferred);
    if (Platform.OS === 'android') {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        const result = await Promise.race([recognizer().getSupportedLocales({}), new Promise<null>(resolve => { timeout = setTimeout(() => resolve(null), 2500); })]);
        if (result) { locale = englishLocale(result.installedLocales, preferred); localeChecked = true; }
      } catch { /* Try device English if the recognizer cannot report installed models. */ }
      finally { clearTimeout(timeout); }
    } else localeChecked = true;
  },
  start(purpose) { recognizer().start({ lang: purpose === 'network' ? englishLocale([], Intl.DateTimeFormat().resolvedOptions().locale) : locale, requiresOnDeviceRecognition: purpose !== 'network', continuous: false, interimResults: false, recordingOptions: { persist: false } }); },
  stop: () => recognizer().stop(),
  abort: () => recognizer().abort(),
  async recognitionIdle() { return await recognizer().getStateAsync() === 'inactive'; },
  speechLimit: () => speech().maxSpeechInputLength,
  speak: (text, done, error) => speech().speak(text, { onDone: done, onStopped: error, onError: error }),
  stopSpeaking: () => speech().stop()
};
// Single shared native session, including during navigation and teardown.
export const voice = new VoiceController(device);

import { waitForVoiceWindow } from './voice-window';

// Device-only dictation and explicit playback. No audio or speech requests to Buddy's API.
export type VoicePhase = 'idle' | 'permission' | 'starting' | 'listening' | 'finishing' | 'speaking' | 'cancelling';
export type VoiceState = { phase: VoicePhase; error: string };
export type DictationPurpose = 'call-control' | 'briefing' | 'briefing-network' | 'conversation' | 'conversation-network' | 'wake' | 'network';
type RecognitionEvents = { ready: () => void; result: (text: string) => void; end: () => void; error: (code?: string) => void };
export interface VoiceDevice {
  requiresReadyEvent?: boolean;
  waitForWindow?(current: () => boolean, purpose?: DictationPurpose): Promise<boolean>;
  canDictate(purpose?: DictationPurpose): boolean;
  requestMicrophone(): Promise<boolean>;
  microphoneGranted?(): Promise<boolean>;
  isForeground(): boolean;
  listen(events: RecognitionEvents): () => void;
  prepare?(purpose?: DictationPurpose): Promise<void>;
  start(purpose?: DictationPurpose): void;
  stop(): void;
  abort(): void;
  recognitionIdle(): Promise<boolean>;
  speechLimit(): number;
  speak(text: string, done: () => void, error: () => void): void;
  stopSpeaking(): Promise<void>;
}
export type VoiceOutcome = { cancelled: boolean; error: string; code?: string; retryable?: boolean; truncated?:boolean };
type Session = { purpose?: 'reply' | 'caller' | DictationPurpose; complete?: (outcome: VoiceOutcome) => void; kind: 'dictation' | 'playback'; truncated?:boolean; cancelled: boolean; started: boolean; stopping?: boolean; retryStartup?: boolean; finalSeen?: boolean; wakeNoSpeech?: boolean; ready?: boolean; code?: string; terminalError?: string; off?: () => void; timer?: ReturnType<typeof setTimeout>; transcript: string; commit?: (text: string) => void };
// Exact English wake phrase only. Never forward ambient speech or trailing commands.
export function isWakePhrase(text: string) {
  return /^hey[\s,]+buddy[.!?]?$/i.test(text.trim());
}
export const MAX_DRAFT = 16000;
export function appendDictation(draft: string, transcript: string) {
  const text = transcript.trim();
  if (!text) return draft;
  const separator = draft && !/\s$/.test(draft) ? ' ' : '';
  return (draft + separator + text).slice(0, MAX_DRAFT);
}
export const MAX_READ_ALOUD = 4000;
export const RECOGNIZER_START_TIMEOUT_MS = 10000;
export const NATIVE_PROBE_TIMEOUT_MS = 1500;
export const FINAL_END_TIMEOUT_MS = 3000;
export const NATIVE_STOP_TIMEOUT_MS = 5000;
export const isSystemRecognition = (purpose?: DictationPurpose) => purpose === 'network' || purpose === 'conversation-network' || purpose === 'briefing-network';
export function speechErrorMessage(code?: string, system = false) {
  switch (code) {
    case 'language-not-supported': case 'language-unavailable': return system ? 'The selected speech language is unavailable.' : 'English offline speech model unavailable. Try another English language or optional system recognition.';
    case 'client': return 'Speech service interrupted. Try again or use system recognition.';
    case 'busy': return 'Speech recognizer is busy. Try again.';
    case 'too-many-requests': return 'Speech service is rate limited. Wait before trying again.';
    case 'not-allowed': case 'service-not-allowed': return 'Microphone or speech service permission denied. Check Android settings.';
    case 'no-speech': case 'speech-timeout': return 'No speech detected. Try again.';
    case 'audio-capture': return 'Microphone capture failed. Close other microphone apps and retry.';
    case 'network': return system ? 'System speech service connection failed. Check internet or use offline recognition.' : 'Offline speech service failed. Check installed English models.';
    default: return 'Dictation failed. Check voice settings or use the keyboard.';
  }
}

export class VoiceController {
  private session?: Session;
  private state: VoiceState = { phase: 'idle', error: '' };
  private observers = new Set<(state: VoiceState) => void>();
  constructor(private device: VoiceDevice) {}
  snapshot() { return this.state; }
  subscribe(observer: (state: VoiceState) => void) {
    this.observers.add(observer); observer(this.state);
    return () => { this.observers.delete(observer); };
  }
  private update(phase: VoicePhase, error = '') {
    this.state = { phase, error };
    this.observers.forEach(observer => observer(this.state));
  }
  private finish(s: Session, error = '') {
    if (this.session !== s) return;
    clearTimeout(s.timer);
    try { s.off?.(); } catch { /* stale callbacks still fenced by session identity */ }
    this.session = undefined;
    const transcript = !s.cancelled && !error && s.kind === 'dictation' && this.device.isForeground() ? s.transcript : '';
    this.update('idle', error);
    try { if (transcript) s.commit?.(transcript); }
    finally { s.complete?.({ cancelled: s.cancelled, error, ...(s.code ? { code: s.code } : {}), ...(s.retryStartup ? { retryable: true } : {}), ...(s.truncated?{truncated:true}:{}) }); }
  }
  // Do not let a stalled bridge promise monopolize the voice session. An
  // unknown native state is NOT evidence that microphone ownership is released.
  private async probeIdle(): Promise<boolean | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([this.device.recognitionIdle(), new Promise<null>(resolve => {
        timer = setTimeout(() => resolve(null), NATIVE_PROBE_TIMEOUT_MS);
      })]);
    } catch { return null; }
    finally { clearTimeout(timer); }
  }
  private finishCapture(s: Session) {
    if (this.session !== s) return;
    if (s.cancelled) { this.finish(s, this.state.error); return; }
    if (s.terminalError) { this.finish(s, s.terminalError); return; }
    if (!s.ready && !s.wakeNoSpeech) {
      s.code = 'start-failed';
      this.finish(s, 'Speech recognizer stopped before listening. Try again or use system recognition.'); return;
    }
    if (!s.transcript && s.purpose !== 'wake') {
      s.code = 'no-speech'; this.finish(s, speechErrorMessage('no-speech')); return;
    }
    this.finish(s);
  }
  // Native recognition normally emits end immediately after a final result
  // or terminal error. Recover a lost end only after confirmed inactivity.
  private awaitNativeEnd(s: Session, delay: number, failure: string) {
    if (this.session !== s || s.cancelled) return;
    clearTimeout(s.timer);
    s.timer = setTimeout(async () => {
      if (this.session !== s || s.cancelled) return;
      const idle = await this.probeIdle();
      if (this.session !== s || s.cancelled) return;
      if (idle === true) this.finishCapture(s);
      else void this.cancel(failure);
    }, delay);
  }
  async dictate(commit: (text: string) => void, purpose?: DictationPurpose, complete?: (outcome: VoiceOutcome) => void, requestPermission = true) {
    if (this.session) { complete?.({ cancelled: false, error: 'Voice is busy.', code: 'busy' }); return; }
    const s: Session = { purpose, kind: 'dictation', cancelled: false, started: false, transcript: '', commit, complete };
    this.session = s; this.update('permission');
    // Bound setup separately from the native recognizer startup watchdog.
    s.timer = setTimeout(() => {
      if (this.session === s && !s.started) this.finish(s, 'Voice setup timed out. Check permissions and try again.');
    }, 30000);
    try {
      if (!this.device.canDictate(purpose)) { this.finish(s, isSystemRecognition(purpose) ? 'System speech recognition unavailable. Use the keyboard.' : 'On-device dictation is unavailable. Try optional system dictation or the keyboard.'); return; }
      // Avoid launching Android's permission activity on every capture when already granted.
      const existing = this.device.microphoneGranted ? await this.device.microphoneGranted() : undefined;
      if (this.session !== s || s.cancelled || !this.device.isForeground()) { this.finish(s, 'Voice start interrupted. Try again in this chat.'); return; }
      const prompting = existing !== true && requestPermission;
      const granted = existing === true || (prompting && await this.device.requestMicrophone());
      if (this.session !== s || s.cancelled) return;
      if (!granted) { this.finish(s, 'Microphone permission denied. Enable it in device settings or type instead.'); return; }
      // Permission may resolve before the OS restores foreground. Screen
      // ownership/navigation cancellation still revokes this attempt.
      if (prompting && !this.device.isForeground()) {
        await waitForVoiceWindow(() => this.session === s && !s.cancelled,
          async () => this.device.isForeground(), undefined, 14);
      }
      if (this.session !== s || s.cancelled || !this.device.isForeground()) { this.finish(s, 'Voice start interrupted. Return to this chat and try again.'); return; }
      let idle = await this.probeIdle();
      for (let attempt = 0; idle === false && attempt < 2; attempt++) {
        if (this.session !== s || s.cancelled) return;
        if (!this.device.isForeground()) { this.finish(s, 'Voice start interrupted.'); return; }
        await new Promise(resolve => setTimeout(resolve, 200));
        if (this.session !== s || s.cancelled) return;
        if (!this.device.isForeground()) { this.finish(s, 'Voice start interrupted.'); return; }
        idle = await this.probeIdle();
      }
      if (this.session !== s || s.cancelled) return;
      if (idle !== true) {
        if (idle === false) s.code = 'busy';
        this.finish(s, idle === false ? speechErrorMessage('busy') : 'Speech service did not report its state. Try again.'); return;
      }
      if (this.device.prepare) await this.device.prepare(purpose);
      if (this.session !== s || s.cancelled || !this.device.isForeground()) { this.finish(s, 'Voice start interrupted. Return to this chat and try again.'); return; }
      if (this.device.waitForWindow && !await this.device.waitForWindow(() => this.session === s && !s.cancelled && this.device.isForeground(), purpose)) {
        this.finish(s, 'Voice start interrupted. Close dialogs and unlock your device, then try again.'); return;
      }
      if (this.session !== s || s.cancelled || !this.device.isForeground()) { this.finish(s, 'Voice start interrupted. Try again in this chat.'); return; }
      s.off = this.device.listen({
        ready: () => {
          if (this.session !== s || !s.started || s.cancelled || s.terminalError || s.wakeNoSpeech || s.ready) return;
          if (!this.device.isForeground()) { void this.cancel('Voice start interrupted.'); return; }
          s.ready = true; this.update('listening');
          if (this.session !== s || s.cancelled) return;
          clearTimeout(s.timer);
          s.timer = setTimeout(() => this.stopDictation(), 60000);
        },
        result: text => {
          if (this.session !== s || !s.started || s.cancelled || s.terminalError || s.wakeNoSpeech || s.finalSeen || !s.ready || !this.device.isForeground()) return;
          s.finalSeen = true;
          // Retain only a match marker, never the ambient transcript.
          if (purpose === 'wake') s.transcript = !s.wakeNoSpeech && isWakePhrase(text) ? 'Hey Buddy' : '';
          else if (text.trim()) s.transcript = text.trim().slice(0, MAX_DRAFT);
          this.update('finishing');
          this.awaitNativeEnd(s, FINAL_END_TIMEOUT_MS, 'Speech recognizer did not finish. Try again.');
        },
        end: () => { if (s.started) this.finishCapture(s); },
        error: code => {
          if (this.session !== s || !s.started || s.cancelled || s.terminalError || s.wakeNoSpeech) return;
          s.transcript = '';
          if (purpose === 'wake' && (code === 'no-speech' || code === 'speech-timeout')) {
            s.wakeNoSpeech = true; this.update('finishing');
          } else {
            s.code = code ?? 'unknown';
            s.terminalError = speechErrorMessage(code, isSystemRecognition(purpose));
            this.update('finishing', s.terminalError);
          }
          // The recognizer itself emits end after an error. Aborting immediately
          // produces a second error/end pair that can corrupt the next session.
          this.awaitNativeEnd(s, FINAL_END_TIMEOUT_MS, s.terminalError || 'Speech recognition did not stop. Try again.');
        }
      });
      clearTimeout(s.timer);
      if (this.device.requiresReadyEvent) {
        this.update('starting');
        if (this.session !== s || s.cancelled) return;
        s.timer = setTimeout(() => { s.code = 'start-timeout'; void this.cancel('Speech service did not become ready. Check the offline model or use system recognition.', true); }, RECOGNIZER_START_TIMEOUT_MS);
      } else {
        s.ready = true; this.update('listening');
        if (this.session !== s || s.cancelled) return;
        s.timer = setTimeout(() => this.stopDictation(), 60000);
      }
      if (this.session !== s || s.cancelled || !this.device.isForeground()) { this.finish(s, 'Voice start interrupted.'); return; }
      s.started = true;
      this.device.start(purpose);
    } catch {
      if (this.session !== s) return;
      if (s.started) void this.cancel('Dictation unavailable. Use the keyboard.');
      else this.finish(s, 'Dictation unavailable. Use the keyboard.');
    }
  }
  stopDictation() {
    const s = this.session;
    if (!s || s.kind !== 'dictation' || this.state.phase !== 'listening') return;
    this.update('finishing');
    if (this.session !== s || s.cancelled) return;
    clearTimeout(s.timer);
    s.timer = setTimeout(() => {
      if (this.session === s && !s.cancelled) void this.cancel('Dictation timed out. Try again.');
    }, NATIVE_STOP_TIMEOUT_MS);
    try { this.device.stop(); } catch { void this.cancel('Could not finish dictation. Try again.'); }
  }
  async speak(text: string, purpose: 'reply' | 'caller' | 'conversation' | 'briefing' = 'reply', complete?: (outcome: VoiceOutcome) => void) {
    if (this.session || !text.trim()) { complete?.({ cancelled: false, error: 'Voice is busy or the reply is empty.' }); return; }
    const s: Session = { purpose, kind: 'playback', cancelled: false, started: true, transcript: '', complete };
    this.session = s; this.update('speaking');
    if (this.session !== s || s.cancelled) return;
    try {
      const limit = Math.min(MAX_READ_ALOUD, this.device.speechLimit());
      if (!this.device.isForeground() || !Number.isFinite(limit) || limit <= 0) throw Error();
      s.truncated=text.length>limit;
      s.timer = setTimeout(() => void this.cancel('Playback timed out.'), 300000);
      this.device.speak(text.slice(0, limit), () => { if (!s.cancelled) this.finish(s); },
        () => { if (!s.cancelled) void this.cancel('Could not play the response.'); });
    } catch { await this.cancel('Read aloud is unavailable.'); }
  }
  async listenForWake(match: () => void, complete: (outcome: VoiceOutcome) => void, requestPermission: boolean) {
    await this.dictate(() => match(), 'wake', complete, requestPermission);
  }
  async cancelWake() {
    if (this.session?.purpose === 'wake') await this.cancel();
  }
  async cancelConversation() {
    if (this.session?.purpose === 'conversation' || this.session?.purpose === 'conversation-network') await this.cancel();
  }
  async cancelBriefing() {
    if (this.session?.purpose === 'briefing' || this.session?.purpose === 'briefing-network') await this.cancel();
  }
  async cancelCallControl() {
    if (this.session?.kind === 'dictation' && this.session.purpose === 'call-control') await this.cancel();
  }
  async cancelCaller() {
    if (this.session?.kind === 'playback' && this.session.purpose === 'caller') await this.cancel();
  }
  async cancel(error = '', retryStartup = false) {
    const s = this.session;
    if (!s) return;
    // User cancellation revokes any automatic retry, even during native teardown.
    if (!retryStartup) s.retryStartup = false;
    if (s.stopping) return;
    s.retryStartup = retryStartup;
    s.stopping = true;
    // Ignore pending final results, including a result delivered during abort.
    s.cancelled = true; s.transcript = ''; clearTimeout(s.timer);
    this.update('cancelling', error);
    if (s.kind === 'playback') {
      // Do not issue a second stop while the first native call remains pending.
      // If it stalls, keep ownership locked and expose a recovery instruction.
      const deadline = new Promise<void>(resolve => {
        s.timer = setTimeout(() => {
          if (this.session === s) this.update('cancelling', 'Playback stop is not responding. Close and reopen Buddy if this persists.');
          resolve();
        }, NATIVE_STOP_TIMEOUT_MS);
      });
      const stopped = (async () => {
        try { await this.device.stopSpeaking(); this.finish(s, error); }
        catch {
          if (this.session === s) {
            clearTimeout(s.timer); s.stopping = false;
            this.update('cancelling', 'Playback stop not confirmed. Tap Cancel again.');
          }
        }
      })();
      await Promise.race([stopped, deadline]);
      return;
    }
    // No capture exists yet. A stalled permission or readiness promise must
    // not monopolize the shared voice session after the user cancels.
    if (!s.started) { this.finish(s, error); return; }
    // Keep the global lock until a terminal native event or confirmed inactivity.
    s.timer = setTimeout(async () => {
      if (this.session !== s) return;
      const idle = await this.probeIdle();
      if (this.session !== s) return;
      if (idle === true) { this.finish(s, error); return; }
      s.retryStartup = false;
      s.stopping = false;
      this.update('cancelling', 'Microphone stop not confirmed. Tap Cancel again.');
    }, NATIVE_STOP_TIMEOUT_MS);
    try { this.device.abort(); } catch { /* wait for inactivity check */ }
  }
}

// One-shot voice playback is authorized by the user at capture, not by model output.
// Navigation or backgrounding invalidates that authorization even if the app returns.
export function mayReadVoiceReply(input: {
  authorizedGeneration: number; currentGeneration: number; focused: boolean; foreground: boolean;
  completed: boolean; replayed: boolean; voiceIdle: boolean;
}) {
  return input.authorizedGeneration === input.currentGeneration && input.focused && input.foreground &&
    input.completed && !input.replayed && input.voiceIdle;
}

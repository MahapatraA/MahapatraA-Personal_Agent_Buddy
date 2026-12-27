// Device-only dictation and explicit playback. No audio or speech requests to Buddy's API.
export type VoicePhase = 'idle' | 'permission' | 'listening' | 'finishing' | 'speaking' | 'cancelling';
export type VoiceState = { phase: VoicePhase; error: string };
export type DictationPurpose = 'call-control' | 'conversation' | 'wake' | 'network';
type RecognitionEvents = { result: (text: string) => void; end: () => void; error: (code?: string) => void };
export interface VoiceDevice {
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
export type VoiceOutcome = { cancelled: boolean; error: string };
type Session = { purpose?: 'reply' | 'caller' | DictationPurpose; complete?: (outcome: VoiceOutcome) => void; kind: 'dictation' | 'playback'; cancelled: boolean; started: boolean; stopping?: boolean; wakeNoSpeech?: boolean; off?: () => void; timer?: ReturnType<typeof setTimeout>; transcript: string; commit?: (text: string) => void };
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
    clearTimeout(s.timer); s.off?.(); this.session = undefined;
    const transcript = !s.cancelled && !error && s.kind === 'dictation' && this.device.isForeground() ? s.transcript : '';
    this.update('idle', error);
    try { if (transcript) s.commit?.(transcript); }
    finally { s.complete?.({ cancelled: s.cancelled, error }); }
  }
  async dictate(commit: (text: string) => void, purpose?: DictationPurpose, complete?: (outcome: VoiceOutcome) => void, requestPermission = true) {
    if (this.session) { complete?.({ cancelled: false, error: 'Voice is busy.' }); return; }
    const s: Session = { purpose, kind: 'dictation', cancelled: false, started: false, transcript: '', commit, complete };
    this.session = s; this.update('permission');
    try {
      if (!this.device.canDictate(purpose)) { this.finish(s, purpose === 'network' ? 'System speech recognition unavailable. Use the keyboard.' : 'On-device dictation is unavailable. Try optional system dictation or the keyboard.'); return; }
      // Avoid launching Android's permission activity on every capture when already granted.
      const existing = this.device.microphoneGranted ? await this.device.microphoneGranted() : undefined;
      if (this.session !== s || s.cancelled || !this.device.isForeground()) { this.finish(s, 'Voice start interrupted. Try again in this chat.'); return; }
      const granted = existing === true || (requestPermission && await this.device.requestMicrophone());
      if (this.session !== s) return;
      if (s.cancelled || !this.device.isForeground()) { this.finish(s, 'Voice start interrupted. Return to this chat and try again.'); return; }
      if (!granted) { this.finish(s, 'Microphone permission denied. Enable it in device settings or type instead.'); return; }
      if (!await this.device.recognitionIdle()) { this.finish(s, 'Speech recognizer is busy. Try again later.'); return; }
      if (this.device.prepare) await this.device.prepare(purpose);
      if (this.session !== s || s.cancelled || !this.device.isForeground()) { this.finish(s, 'Voice start interrupted. Return to this chat and try again.'); return; }
      s.off = this.device.listen({
        result: text => {
          if (this.session !== s || s.cancelled) return;
          // Retain only a match marker, never the ambient transcript.
          if (purpose === 'wake') s.transcript = !s.wakeNoSpeech && isWakePhrase(text) ? 'Hey Buddy' : '';
          else if (text.trim()) s.transcript = text.trim().slice(0, MAX_DRAFT);
        },
        end: () => this.finish(s, s.cancelled ? this.state.error : s.transcript || purpose === 'wake' ? '' : 'No speech detected. Try again or type.'),
        error: code => {
          if (this.session !== s || s.cancelled) return;
          if (purpose === 'wake' && (code === 'no-speech' || code === 'speech-timeout')) {
            s.wakeNoSpeech = true; s.transcript = ''; // Native end still required before restarting.
            return;
          }
          const reason = code === 'language-not-supported' || code === 'language-unavailable' ? 'English offline speech model unavailable.' : code === 'busy' ? 'Speech recognizer is busy.' : code === 'not-allowed' ? 'Microphone permission denied.' : code === 'no-speech' || code === 'speech-timeout' ? 'No speech detected.' : 'Dictation failed.';
          void this.cancel(reason + ' Check voice settings and retry, or use the keyboard.');
        }
      });
      s.started = true; this.update('listening');
      s.timer = setTimeout(() => this.stopDictation(), 60000);
      this.device.start(purpose);
    } catch {
      if (s.started) void this.cancel('Dictation unavailable. Use the keyboard.');
      else this.finish(s, 'Dictation unavailable. Use the keyboard.');
    }
  }
  stopDictation() {
    const s = this.session;
    if (!s || s.kind !== 'dictation' || this.state.phase !== 'listening') return;
    this.update('finishing'); clearTimeout(s.timer);
    s.timer = setTimeout(() => void this.cancel('Dictation timed out. Try again.'), 5000);
    try { this.device.stop(); } catch { void this.cancel('Could not finish dictation. Try again.'); }
  }
  async speak(text: string, purpose: 'reply' | 'caller' | 'conversation' = 'reply', complete?: (outcome: VoiceOutcome) => void) {
    if (this.session || !text.trim()) { complete?.({ cancelled: false, error: 'Voice is busy or the reply is empty.' }); return; }
    const s: Session = { purpose, kind: 'playback', cancelled: false, started: true, transcript: '', complete };
    this.session = s; this.update('speaking');
    try {
      const limit = Math.min(MAX_READ_ALOUD, this.device.speechLimit());
      if (!this.device.isForeground() || !Number.isFinite(limit) || limit <= 0) throw Error();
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
    if (this.session?.purpose === 'conversation') await this.cancel();
  }
  async cancelCallControl() {
    if (this.session?.kind === 'dictation' && this.session.purpose === 'call-control') await this.cancel();
  }
  async cancelCaller() {
    if (this.session?.kind === 'playback' && this.session.purpose === 'caller') await this.cancel();
  }
  async cancel(error = '') {
    const s = this.session;
    if (!s || s.stopping) return;
    // Ignore pending final results, including a result delivered during abort.
    s.cancelled = true; s.transcript = ''; clearTimeout(s.timer);
    this.update('cancelling', error);
    if (s.kind === 'playback') {
      s.stopping = true;
      try { await this.device.stopSpeaking(); this.finish(s, error); }
      catch { if (this.session === s) { s.stopping = false; this.update('cancelling', 'Playback stop not confirmed. Tap Cancel again.'); } }
      return;
    }
    if (!s.started) return; // Pending permission resolves without starting the microphone.
    // Keep the global lock until a terminal native event or confirmed inactivity.
    s.timer = setTimeout(async () => {
      if (this.session !== s) return;
      try { if (await this.device.recognitionIdle()) { this.finish(s, error); return; } } catch { /* retry manually */ }
      if (this.session === s) this.update('cancelling', 'Microphone stop not confirmed. Tap Cancel again.');
    }, 5000);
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

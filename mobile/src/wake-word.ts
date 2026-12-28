import type { VoiceController } from './voice';

export const MAX_WAKE_MS = 5 * 60000;
export const MAX_WAKE_ATTEMPTS = 40;
export const WAKE_GAP_MS = 700;
export const WAKE_BUSY_GAP_MS = 2000;

export type WakeState = { phase: 'off' | 'listening' | 'waiting' | 'handoff'; notice: string };
type WakePort = {
  voice: Pick<VoiceController, 'snapshot' | 'listenForWake' | 'cancelWake'>;
  eligible: () => boolean;
  activate: () => boolean;
};

/** One explicitly armed, foreground-only activation. No background service,
 * durable preference, ambient transcript storage or automatic rearming. */
export class WakeWordSession {
  private state: WakeState = { phase: 'off', notice: '' };
  private generation = 0;
  private attempts = 0;
  private recoveryRetries = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private expiry?: ReturnType<typeof setTimeout>;
  private observers = new Set<(state: WakeState) => void>();
  constructor(private readonly port: WakePort) {}
  snapshot() { return this.state; }
  subscribe(observer: (state: WakeState) => void) {
    this.observers.add(observer); observer(this.state);
    return () => { this.observers.delete(observer); };
  }
  private update(phase: WakeState['phase'], notice = '') {
    this.state = { phase, notice };
    this.observers.forEach(observer => observer(this.state));
  }
  start() {
    if (this.state.phase !== 'off' || !this.port.eligible() || this.port.voice.snapshot().phase !== 'idle') return false;
    const generation = ++this.generation;
    this.attempts = 0; this.recoveryRetries = 0;
    this.update('waiting');
    this.expiry = setTimeout(() => {
      if (this.generation === generation) this.stop('Wake-word time limit reached. Arm again or use Voice.');
    }, MAX_WAKE_MS);
    this.listen(generation);
    return true;
  }
  stop(notice = '') {
    if (this.state.phase === 'off') return;
    ++this.generation; clearTimeout(this.timer); clearTimeout(this.expiry);
    this.update('off', notice);
    void this.port.voice.cancelWake().catch(() => undefined);
  }
  private eligible(generation: number) {
    if (this.generation !== generation || this.state.phase === 'off') return false;
    if (!this.port.eligible()) { this.stop('Wake word disarmed.'); return false; }
    return true;
  }
  private listen(generation: number) {
    if (!this.eligible(generation)) return;
    if (this.attempts >= MAX_WAKE_ATTEMPTS || this.port.voice.snapshot().phase !== 'idle') {
      this.stop('Wake-word listening paused. Arm again or use Voice.'); return;
    }
    const requestPermission = this.attempts++ === 0;
    this.update('listening');
    let matched = false;
    void this.port.voice.listenForWake(() => {
      if (this.eligible(generation)) matched = true;
    }, outcome => {
      if (!this.eligible(generation)) return;
      if (outcome.cancelled || outcome.error) {
        const retryable = (!outcome.cancelled && ['busy', 'client', 'start-failed'].includes(outcome.code ?? '')) ||
          (outcome.retryable === true && outcome.code === 'start-timeout');
        if (retryable && this.recoveryRetries++ < 2) {
          this.update('waiting', 'Offline recognizer interrupted. Retrying shortly…');
          this.timer = setTimeout(() => this.listen(generation), WAKE_BUSY_GAP_MS);
          return;
        }
        this.stop(outcome.error || 'Wake word disarmed.'); return;
      }
      this.recoveryRetries = 0;
      this.update(matched ? 'handoff' : 'waiting');
      this.timer = setTimeout(() => {
        if (!this.eligible(generation)) return;
        if (!matched) { this.listen(generation); return; }
        if (this.port.voice.snapshot().phase !== 'idle') {
          this.stop('Voice is busy. Use the Voice button.'); return;
        }
        // Drop the wake lease before starting a normal M30.3 session.
        this.stop();
        try { if (this.port.activate()) return; } catch { /* fail closed */ }
        this.update('off', 'Could not start voice chat. Use the Voice button.');
      }, WAKE_GAP_MS);
    }, requestPermission).catch(() => {
      if (this.generation === generation) this.stop('Wake-word recognition unavailable. Use Voice or type.');
    });
  }
}

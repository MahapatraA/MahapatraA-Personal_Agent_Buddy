// Native events are ephemeral device events, never chat messages or tools.
export type CallerStatus = { available: boolean; roleHeld: boolean; contactsGranted: boolean; nativeEnabled: boolean };
export type CallerDevice = {
  available(): boolean;
  isForeground(): boolean;
  status(): Promise<CallerStatus>;
  requestRole(): Promise<void>;
  manageRole(): Promise<void>;
  requestContacts(): Promise<boolean>;
  setEnabled(enabled: boolean): Promise<string | null>;
  subscribe(listener: (event: unknown) => void): () => void;
};
export type CallerVoice = {
  idle(): boolean;
  speak(text: string): void;
  cancel(): void;
};

export function callerText(event: unknown, session: string, now: number, notBefore = -Infinity): string | null {
  if (!event || typeof event !== 'object') return null;
  const data = event as Record<string, unknown>;
  if (data.session !== session || typeof data.createdAt !== 'number' || !Number.isFinite(data.createdAt) ||
      data.createdAt <= notBefore || now - data.createdAt > 2000 || data.createdAt > now + 250) return null;
  if (data.name === null) return 'Incoming call from an unidentified caller.';
  if (typeof data.name !== 'string' || data.name.length > 80 || data.name.trim() !== data.name ||
      !/^[\p{L}\p{M} .’'_-]+$/u.test(data.name) || !/\p{L}/u.test(data.name)) return null;
  return 'Incoming call from ' + data.name + '.';
}

/** One controller per signed-in app session. No persistence, replay or background playback. */
export class CallerAnnouncementsController {
  private session: string | null = null;
  private generation = 0;
  private closed = false;
  private unsubscribe: () => void = () => {};
  private lastAt = -Infinity;
  private backgroundAt = -Infinity;
  private listening = false;
  constructor(readonly device: CallerDevice, private voice: CallerVoice, private now = Date.now) {
    if (!device.available()) return;
    try { this.unsubscribe = device.subscribe(event => {
      const session = this.session;
      if (this.closed || !session || !device.isForeground() || !voice.idle()) return;
      const time = this.now();
      const text = callerText(event, session, time, this.backgroundAt);
      if (!text || time - this.lastAt < 5000) return;
      this.lastAt = time;
      voice.speak(text);
    }); this.listening = true; } catch { /* Unavailable native event bridge: fail closed. */ }
  }

  enabled() { return !this.closed && this.session !== null; }
  async status() {
    const stamp = this.generation;
    const state = await this.device.status();
    if (stamp === this.generation && this.enabled() && (!state.available || !state.roleHeld || !state.contactsGranted || !state.nativeEnabled)) await this.disable();
    return state;
  }
  async enable() {
    if (this.closed || !this.listening || !this.device.available() || !this.device.isForeground()) return false;
    const stamp = ++this.generation;
    const state = await this.device.status();
    if (stamp !== this.generation || this.closed || !this.device.isForeground() || !state.available || !state.roleHeld || !state.contactsGranted) return false;
    let session: string | null;
    try { session = await this.device.setEnabled(true); }
    catch (error) {
      if (stamp === this.generation && !this.closed) await this.disable().catch(() => undefined);
      throw error;
    }
    if (stamp !== this.generation || this.closed) return false;
    if (!session || !this.device.isForeground()) { await this.disable(); return false; }
    this.session = session;
    return true;
  }
  async disable() {
    this.generation++; this.session = null; this.voice.cancel();
    if (this.device.available()) await this.device.setEnabled(false);
  }
  background() { this.backgroundAt = this.now(); this.voice.cancel(); }
  close() {
    if (this.closed) return;
    this.closed = true; try { this.unsubscribe(); } catch { /* Native bridge teardown. */ }
    void this.disable().catch(() => undefined);
  }
}

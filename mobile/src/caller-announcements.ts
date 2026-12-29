import { defaultCallerRules, evaluateCallerRules, validCallerLabel, validatedCallerRules, type CallerRules } from './caller-rules';
// Native events are ephemeral device events, never chat messages or tools.
export type CallerStatus = { available: boolean; roleHeld: boolean; contactsGranted: boolean; nativeEnabled: boolean; componentReady?: boolean; dialerHeld?: boolean; screeningAvailable?: boolean; backgroundSupported?: boolean; phoneStateGranted?: boolean; backgroundEnabled?: boolean };
export function callerSourceReady(state: CallerStatus) {
  return state.dialerHeld === true || (state.roleHeld && state.componentReady !== false);
}
export type CallerDevice = {
  available(): boolean;
  isForeground(): boolean;
  status(): Promise<CallerStatus>;
  requestRole(): Promise<void>;
  windowReady?(): Promise<boolean>;
  manageRole(): Promise<void>;
  requestContacts(): Promise<boolean>;
  setEnabled(enabled: boolean): Promise<string | null>;
  enableBackground?(rules: CallerRules): Promise<string | null>;
  requestPhoneState?(): Promise<boolean>;
  revoke?(token: string): Promise<void>;
  subscribe(listener: (event: unknown) => void): () => void;
};
export type CallerVoice = {
  idle(): boolean;
  speak(text: string): void;
  cancel(): void;
};

function callerLabel(event: unknown, session: string, now: number, notBefore = -Infinity): { label: string | null } | null {
  if (!event || typeof event !== 'object') return null;
  const data = event as Record<string, unknown>;
  if (data.session !== session || typeof data.createdAt !== 'number' || !Number.isFinite(data.createdAt) ||
      data.createdAt <= notBefore || now - data.createdAt > 2000 || data.createdAt > now + 250) return null;
  if (data.name === null) return { label: null };
  return validCallerLabel(data.name) ? { label: data.name } : null;
}
export function callerText(event: unknown, session: string, now: number, notBefore = -Infinity): string | null {
  const caller = callerLabel(event, session, now, notBefore);
  if (!caller) return null;
  const date = new Date(now);
  return evaluateCallerRules(defaultCallerRules(), caller.label, date.getHours() * 60 + date.getMinutes()).text;
}

/** One controller per signed-in app session. No persistence or replay; background playback is separately authorized and native. */
export class CallerAnnouncementsController {
  private session: string | null = null;
  private nativeBackground = false;
  private generation = 0;
  private closed = false;
  private unsubscribe: () => void = () => {};
  private lastAt = -Infinity;
  private backgroundAt = -Infinity;
  private listening = false;
  private rules = defaultCallerRules();
  constructor(readonly device: CallerDevice, private voice: CallerVoice, private now = Date.now) {
    if (!device.available()) return;
    try { this.unsubscribe = device.subscribe(event => {
      const session = this.session;
      if (this.closed || !session || !device.isForeground() || !voice.idle()) return;
      const time = this.now();
      const caller = callerLabel(event, session, time, this.backgroundAt);
      if (!caller) return;
      const date = new Date(time);
      const text = evaluateCallerRules(this.rules, caller.label, date.getHours() * 60 + date.getMinutes()).text;
      if (!text || time - this.lastAt < 5000) return;
      this.lastAt = time;
      voice.speak(text);
    }); this.listening = true; } catch { /* Unavailable native event bridge: fail closed. */ }
  }

  rulesSnapshot(): CallerRules {
    return validatedCallerRules(this.rules) ?? defaultCallerRules();
  }
  async applyRules(input: unknown): Promise<boolean> {
    const rules = validatedCallerRules(input);
    if (!rules || this.closed || !this.device.isForeground()) return false;
    // Revoke current native authorization and cancel speech before new rules take effect.
    // The user explicitly re-enables announcements under the changed policy.
    const disabling = this.disable();
    const stamp = this.generation;
    await disabling;
    if (this.closed || stamp !== this.generation || !this.device.isForeground()) return false;
    this.rules = rules;
    return true;
  }
  enabled() { return !this.closed && this.session !== null; }
  backgroundEnabled() { return this.enabled() && this.nativeBackground; }
  async status() {
    const stamp = this.generation;
    const state = await this.device.status();
    if (stamp === this.generation && this.enabled() && (!state.available || !callerSourceReady(state) || !state.contactsGranted || !state.nativeEnabled ||
      (this.nativeBackground && (!state.phoneStateGranted || !state.backgroundEnabled)))) await this.disable();
    return state;
  }
  async enable(background = false) {
    if (this.closed || !this.listening || !this.device.available() || !this.device.isForeground()) return false;
    const stamp = ++this.generation;
    const state = await this.device.status();
    if (stamp !== this.generation || this.closed || !this.device.isForeground() || !state.available || !callerSourceReady(state) || !state.contactsGranted ||
      (background && (!state.backgroundSupported || !state.phoneStateGranted || !this.device.enableBackground))) return false;
    let session: string | null;
    try { session = background ? await this.device.enableBackground!(this.rulesSnapshot()) : await this.device.setEnabled(true); }
    catch (error) {
      if (stamp === this.generation && !this.closed) await this.disable().catch(() => undefined);
      throw error;
    }
    if (stamp !== this.generation || this.closed) {
      if (session && this.device.revoke) await this.device.revoke(session).catch(() => undefined);
      return false;
    }
    if (!session || !this.device.isForeground()) { await this.disable(); return false; }
    this.session = session;
    this.nativeBackground = background;
    return true;
  }
  async disable() {
    this.generation++; this.session = null; this.nativeBackground = false; this.voice.cancel();
    if (this.device.available()) await this.device.setEnabled(false);
  }
  background() { this.backgroundAt = this.now(); this.voice.cancel(); }
  close() {
    if (this.closed) return;
    this.closed = true; this.rules = defaultCallerRules(); try { this.unsubscribe(); } catch { /* Native bridge teardown. */ }
    void this.disable().catch(() => undefined);
  }
}

/** Device-local preferences, not authorization credentials. No microphone, tool
 * approval, OAuth, notification or locked-screen grants are restored here. */
export type VoiceLanguage = 'device' | 'en-IN' | 'en-US' | 'en-GB';
export type ChatPreferences = { useMemory: boolean; allowActions: boolean; voiceLanguage: VoiceLanguage };
export const defaultPreferences = (): ChatPreferences => ({ useMemory: false, allowActions: false, voiceLanguage: 'device' });
export type PreferenceStorage = { read(): Promise<string | null>; write(value: string): Promise<void>; clear(): Promise<void> };
export type PreferenceState = { owner: string | null; prefs: ChatPreferences; busy: boolean; error: string };
// A retry uses the original idempotency key and payload. It must not start a
// new operation with consent the user has since withdrawn.
export function mayRetryWithPreferences(input: { useMemory?: boolean; allowActions?: boolean }, prefs: ChatPreferences, busy: boolean) {
  return !busy && (!input.useMemory || prefs.useMemory) && (!input.allowActions || prefs.allowActions);
}
const unavailable = 'Could not save device preferences. Memory and action proposals are off. Try again.';
function decode(raw: string | null, owner: string, origin: string): ChatPreferences {
  if (!raw || raw.length > 2048) return defaultPreferences();
  try {
    const data = JSON.parse(raw);
    if (data?.v !== 1 || data.owner !== owner || data.origin !== origin ||
        typeof data.useMemory !== 'boolean' || typeof data.allowActions !== 'boolean' ||
        !['device', 'en-IN', 'en-US', 'en-GB'].includes(data.voiceLanguage)) return defaultPreferences();
    return { useMemory: data.useMemory, allowActions: data.allowActions, voiceLanguage: data.voiceLanguage };
  } catch { return defaultPreferences(); }
}
export class PreferencesController {
  private state: PreferenceState = { owner: null, prefs: defaultPreferences(), busy: false, error: '' };
  private epoch = 0;
  private tail: Promise<unknown> = Promise.resolve();
  constructor(private store: PreferenceStorage, private origin: string, private notify: (state: PreferenceState) => void, private invalidateSession: () => void = () => {}) {}
  snapshot() { return this.state; }
  private update(state: PreferenceState) { this.state = state; this.notify(state); }
  private queue(task: () => Promise<void>) {
    const result = this.tail.then(task);
    this.tail = result.catch(() => undefined);
    return result;
  }
  open(owner: string, restore: boolean) {
    const epoch = ++this.epoch;
    this.update({ owner, prefs: defaultPreferences(), busy: true, error: '' });
    return this.queue(async () => {
      if (epoch !== this.epoch) return;
      let prefs = defaultPreferences(), error = '';
      try {
        if (restore) prefs = decode(await this.store.read(), owner, this.origin);
        else await this.store.clear(); // Explicit sign-in never inherits previous session consent.
      } catch { error = unavailable; }
      if (epoch === this.epoch) this.update({ owner, prefs, busy: false, error });
    });
  }
  change(owner: string, patch: Partial<ChatPreferences>) {
    if (owner !== this.state.owner || this.state.busy) return Promise.resolve();
    const epoch = this.epoch;
    const old = this.state.prefs;
    const next: ChatPreferences = {
      useMemory: typeof patch.useMemory === 'boolean' ? patch.useMemory : old.useMemory,
      allowActions: typeof patch.allowActions === 'boolean' ? patch.allowActions : old.allowActions,
      voiceLanguage: patch.voiceLanguage && ['device', 'en-IN', 'en-US', 'en-GB'].includes(patch.voiceLanguage) ? patch.voiceLanguage : old.voiceLanguage
    };
    // Revocation is immediate; new opt-in is enabled only after a successful save.
    this.update({ owner, prefs: { ...old, useMemory: old.useMemory && next.useMemory, allowActions: old.allowActions && next.allowActions }, busy: true, error: '' });
    return this.queue(async () => {
      if (epoch !== this.epoch) return;
      try {
        await this.store.write(JSON.stringify({ v: 1, owner, origin: this.origin, ...next }));
        if (epoch === this.epoch) this.update({ owner, prefs: next, busy: false, error: '' });
      } catch {
        // Best effort removal prevents a failed revocation from restoring stale consent.
        let removed = false;
        try { await this.store.clear(); removed = true; } catch { /* Invalidate the authenticated session below. */ }
        if (epoch === this.epoch) {
          this.update({ owner, prefs: defaultPreferences(), busy: !removed, error: unavailable });
          // If even deletion fails, the on-disk opt-in may still exist. Do not
          // keep an active refresh family that could restore it after restart.
          if (!removed) this.invalidateSession();
        }
      }
    });
  }
  close() {
    ++this.epoch;
    this.update({ owner: null, prefs: defaultPreferences(), busy: false, error: '' });
    // Runs after any in-flight write so a stale write cannot resurrect settings.
    return this.queue(() => this.store.clear());
  }
}

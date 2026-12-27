export type CallAction = 'answer' | 'reject';
export type CallStatus = 'integrationPending' | 'roleRequired' | 'unavailable' | 'noRingingCall' | 'ringing';
export type CallResult = 'requested' | 'stale' | 'unavailable' | 'unknown';
export type CallGrant = { token: string; expiresAt: number };
export interface IncomingCallDevice {
  status(): Promise<CallStatus>;
  isForeground(): boolean;
  begin(): Promise<CallGrant | null>;
  perform(token: string, action: CallAction): Promise<CallResult>;
  cancel(token: string): Promise<void>;
}

// Only final, exact, local English commands. No substring matching, LLM,
// chat text, partial transcript, ambient listening or model-generated actions.
export function parseCallCommand(transcript: string): CallAction | null {
  const command = transcript.trim().toLowerCase().replace(/^buddy[, ]+/, '').replace(/[.!?]$/, '').trim();
  const match = /^(answer|reject|decline)(?:(?: this| the)? call)?$/.exec(command);
  return match ? match[1] === 'answer' ? 'answer' : 'reject' : null;
}

export interface CallVoice {
  idle(): boolean;
  dictate(commit: (text: string) => void): Promise<void>;
  cancel(): Promise<void>;
}

export class IncomingCallController {
  private focused = false;
  private generation = 0;
  private grant?: CallGrant;
  private busy = false;
  private timer?: ReturnType<typeof setTimeout>;
  constructor(private device: IncomingCallDevice, private voice: CallVoice,
    private report: (message: string) => void, private now = Date.now) {}

  focus() { this.focused = true; }
  private active(generation: number) {
    return this.focused && this.device.isForeground() && this.generation === generation;
  }
  private revoke(grant: CallGrant) { void this.device.cancel(grant.token).catch(() => undefined); }
  cancel() {
    this.generation++;
    clearTimeout(this.timer);
    const grant = this.grant;
    this.grant = undefined;
    this.busy = false;
    if (grant) this.revoke(grant);
    void this.voice.cancel().catch(() => undefined);
  }
  blur() { this.focused = false; this.cancel(); }
  async start() {
    if (!this.focused || !this.device.isForeground() || this.busy || !this.voice.idle()) return;
    const generation = ++this.generation;
    this.busy = true;
    try {
      const grant = await this.device.begin();
      if (!this.active(generation)) { if (grant) this.revoke(grant); return; }
      if (!grant || grant.expiresAt <= this.now() || !this.voice.idle()) {
        if (grant) this.revoke(grant);
        this.busy = false; this.report('No eligible ringing call or microphone busy.'); return;
      }
      this.grant = grant;
      this.timer = setTimeout(() => {
        if (!this.active(generation)) return;
        this.cancel(); this.report('Voice command expired. Use the phone app.');
      }, Math.min(15000, grant.expiresAt - this.now()));
      this.report('Speak exactly: answer call or reject call.');
      await this.voice.dictate(text => { void this.complete(generation, grant, text); });
      // Dictation start may fail without delivering a final transcript.
      if (this.active(generation) && this.grant === grant && this.voice.idle()) {
        this.cancel(); this.report('No voice command captured.');
      }
    } catch {
      if (this.active(generation)) { this.cancel(); this.report('Voice control unavailable. Use the phone app.'); }
    }
  }
  private async complete(generation: number, grant: CallGrant, text: string) {
    if (!this.active(generation) || this.grant !== grant) return;
    this.grant = undefined; clearTimeout(this.timer);
    const action = parseCallCommand(text);
    if (!action || this.now() >= grant.expiresAt) {
      this.revoke(grant); this.busy = false;
      this.report('No action taken. Use an exact command while the call is ringing.'); return;
    }
    try {
      const outcome = await this.device.perform(grant.token, action);
      if (!this.active(generation)) return;
      this.report(outcome === 'requested' ? 'Request sent to Android. Check the phone app for call status.' :
        outcome === 'unknown' ? 'Call outcome unknown. Check the phone app; do not retry automatically.' :
        'No action taken. The ringing call is no longer eligible.');
    } catch {
      if (this.active(generation)) this.report('Call outcome unknown. Check the phone app; do not retry automatically.');
    } finally {
      this.revoke(grant);
      if (this.active(generation)) this.busy = false;
    }
  }
}

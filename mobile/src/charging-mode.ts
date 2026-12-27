export const CHARGING_MODE_MS = 15 * 60000;
export type ChargingState = { phase: 'off' | 'starting' | 'active' | 'stopping'; notice: string };
export interface ChargingPort {
  eligible(): boolean;
  start(): Promise<string | null>;
  stop(token: string): Promise<void>;
  ended(): void;
}
const tokenValid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f-]{36}$/.test(value);

/** Optional screen-awake lease. Native independently enforces power/lock,
 * lifecycle and timeout; JS cancels its scoped voice flow on lease loss. */
export class ChargingSession {
  private state: ChargingState = { phase: 'off', notice: '' };
  private generation = 0;
  private token?: string;
  private timer?: ReturnType<typeof setTimeout>;
  private endedDuringStart = new Set<string>();
  private observers = new Set<(state: ChargingState) => void>();
  constructor(private port: ChargingPort) {}
  snapshot() { return this.state; }
  subscribe(observer: (state: ChargingState) => void) {
    this.observers.add(observer); observer(this.state);
    return () => { this.observers.delete(observer); };
  }
  private update(phase: ChargingState['phase'], notice = '') {
    this.state = { phase, notice };
    this.observers.forEach(observer => observer(this.state));
  }
  async start() {
    if (this.state.phase !== 'off' || !this.port.eligible()) return false;
    const generation = ++this.generation;
    this.endedDuringStart.clear();
    this.update('starting');
    try {
      const token = await this.port.start();
      if (!tokenValid(token)) {
        if (this.generation === generation) this.update('off', 'Charging mode is unavailable. Connect a charger and keep Buddy open.');
        return false;
      }
      if (this.generation !== generation || !this.port.eligible() || this.endedDuringStart.has(token)) {
        await this.port.stop(token);
        if (this.generation === generation) this.update('off', 'Charging mode ended before activation.');
        return false;
      }
      this.token = token;
      this.update('active');
      this.timer = setTimeout(() => this.stop('Charging mode time limit reached.'), CHARGING_MODE_MS);
      return true;
    } catch {
      if (this.generation === generation) this.update('off', 'Charging mode unavailable. Use normal voice controls.');
      return false;
    }
  }
  stop(notice = '') {
    if (this.state.phase === 'off' || this.state.phase === 'stopping') return;
    const generation = ++this.generation;
    clearTimeout(this.timer);
    const token = this.token;
    this.port.ended();
    if (!token) { this.update('off', notice); return; }
    this.update('stopping', notice);
    void this.port.stop(token).then(() => {
      if (this.generation === generation) { this.token = undefined; this.update('off', notice); }
    }).catch(() => {
      if (this.generation !== generation) return;
      // Do not start another lease until native independently expires or stops.
      this.token = token;
      this.update('active', 'Could not confirm screen-awake stop. Tap Turn off again or leave Buddy.');
    });
  }
  nativeEnded(token: string, reason: string) {
    if (!tokenValid(token)) return;
    if (this.state.phase === 'starting') {
      if (this.endedDuringStart.size < 8) this.endedDuringStart.add(token);
      return;
    }
    if (this.token !== token) return;
    ++this.generation; clearTimeout(this.timer);
    this.token = undefined;
    if (this.state.phase !== 'stopping') this.port.ended();
    this.update('off', reason === 'expired' ? 'Charging mode time limit reached.' : 'Charging mode ended.');
  }
}

export type PlatformName = 'android' | 'ios';
export interface PushApi {
  notificationStatus(): Promise<{ enabled: boolean }>;
  notificationDeliveries?(id:string):Promise<{items:ProviderDelivery[]}>;
  notificationRegistration(id: string): Promise<{ registered: boolean }>;
  registerNotification(id: string, token: string, platform: PlatformName, tracked?: true): Promise<{ registered: boolean; deliveryBinding?: string }>;
  uploadNotificationReceipts?(id: string, items: { deliveryId: string; receivedAt: number; display: 'posted' | 'blocked' | 'unavailable' | 'unknown' }[]): Promise<{ saved: boolean }>;
  removeNotification(id: string): Promise<{ registered: boolean }>;
  testNotification(id: string, testId?: string): Promise<{ accepted: boolean; testId?: string }>;
  backgroundStatus?(): Promise<{ enabled: boolean }>;
  backgroundHistory?(): Promise<{ items: BackgroundRun[] }>;
}
export interface PushStorage {
  installationId(): Promise<string>;
  owner(): Promise<string | null>;
  setOwner(owner: string | null): Promise<void>;
}
export type BackgroundRun = { id: string; kind: 'maintenance' | 'reminder' | 'briefing' | 'job_monitor'; status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'; scheduledAt: string; finishedAt: string | null; errorCode: string | null };
export type ProviderDelivery={id:string;kind:PushEvent['kind'];status:string;createdAt:string;receivedAt:string|null;display:string|null;attempts?:number;retryAt?:string|null};
export type PushDisplay = 'posted' | 'blocked' | 'unavailable' | 'system_opened' | 'unknown';
export type PushEvent = { kind: 'briefing_voice' | 'briefing' | 'reminder' | 'update' | 'test'; opened: boolean; testId?: string; display?: PushDisplay };
export type PushReceipt = { deliveryId: string; kind: PushEvent['kind']; receivedAt: number; display: PushDisplay; testId?: string };
export type PushTest = { testId: string | null; startedAt: string; acceptance: 'sending' | 'accepted' | 'unconfirmed'; correlated: boolean; receivedAt: string | null; display: PushDisplay };
export function describeBackgroundRun(run: BackgroundRun, now = Date.now()) {
  if (run.status === 'completed') return run.kind === 'reminder' ? 'Worker completed; FCM accepted, device delivery unconfirmed' : 'Worker completed; push may not have been requested';
  if (run.errorCode === 'delivery_unconfirmed') return 'Worker ran; notification delivery unconfirmed';
  if (run.status === 'queued' && now - Date.parse(run.scheduledAt) > 120000) return 'Overdue; check backend worker and Redis';
  if (run.status === 'running' && now - Date.parse(run.scheduledAt) > 120000) return 'Running past scheduled time; check worker';
  if (run.status === 'failed') return 'Failed; check worker and device registration';
  return run.status;
}
export type PushChannels = { systemEnabled: boolean; updates: string; briefings: string };
export interface PushNative {
  available(): boolean;
  platform: PlatformName;
  permission(prompt: boolean): Promise<boolean>;
  token(replace?: boolean): Promise<string>;
  channels?(): Promise<PushChannels | null>;
  testId?(): string;
  localTest?(briefing: boolean): Promise<boolean>;
  tracked?(): boolean;
  configureReceipts?(installationId: string, binding: string): Promise<void>;
  clearReceipts?(): Promise<void>;
  consumeOpened?(installationId: string): Promise<PushReceipt | null>;
  receiptHistory?(installationId: string): Promise<PushReceipt[]>;
  stop(): Promise<void>;
  subscribe(refresh: () => void, message: (event?: PushEvent) => void): () => void;
}

// Native Firebase has one token and one owner on the device; serialize across account managers.
const nativeQueues = new WeakMap<PushNative, Promise<unknown>>();
export class PushManager {
  private unsubscribe?: () => void;
  private closed = false;
  private receipts: PushReceipt[] = [];
  private receiptRevision = 0;
  private uploaded = new Set<string>();
  receiptHistory() { return [...this.receipts]; }
  private async loadReceipts(id: string) {
    if (!this.native.receiptHistory || this.closed || await this.storage.owner() !== this.userId) return;
    const revision = this.receiptRevision;
    const items = await this.native.receiptHistory(id).catch(() => null);
    if (!this.closed && items && revision === this.receiptRevision && await this.storage.owner() === this.userId) {
      this.receipts = items;
      if (this.testState?.testId) {
        const matching = items.find(item => item.testId === this.testState?.testId);
        if (matching) this.testState = { ...this.testState, receivedAt: new Date(matching.receivedAt).toISOString(), display: matching.display };
      }
      this.changed();
      const opened = await this.native.consumeOpened?.(id).catch(() => null);
      if (opened && !this.closed && revision === this.receiptRevision && await this.storage.owner() === this.userId) {
        this.message({ kind: opened.kind, testId: opened.testId, opened: true, display: 'system_opened' });
      }
      const pending = items.filter(item => !this.uploaded.has(item.deliveryId) && item.display !== 'system_opened')
        .map(item => ({ deliveryId: item.deliveryId, receivedAt: item.receivedAt, display: item.display as 'posted' | 'blocked' | 'unavailable' | 'unknown' }));
      // Only authenticated, opted-in foreground synchronization uploads bounded
      // generic device evidence; the headless receipt handler never uses credentials.
      if (this.api.uploadNotificationReceipts && pending.length && !this.closed && revision === this.receiptRevision) {
        const result = await this.api.uploadNotificationReceipts(id, pending).catch(() => null);
        if (result?.saved && !this.closed && revision === this.receiptRevision) {
          if (this.uploaded.size > 200) this.uploaded.clear();
          pending.forEach(item => this.uploaded.add(item.deliveryId));
        }
      }
    }
  }
  private lastReceivedAt: string | null = null;
  private testState: PushTest | null = null;
  private syncFlight?: Promise<void>;
  private refreshPending = false;
  private observers = new Set<() => void>();
  diagnostics() { return this.testState ? { ...this.testState } : null; }
  subscribeDiagnostics(listener: () => void) { this.observers.add(listener); return () => { this.observers.delete(listener); }; }
  private changed() { for (const listener of this.observers) try { listener(); } catch { /* UI observer only */ } }
  async providerHistory():Promise<ProviderDelivery[]|null> {
    if (!this.api.notificationDeliveries || this.closed || await this.storage.owner()!==this.userId) return null;
    const revision=this.receiptRevision;
    try {
      const data=await this.api.notificationDeliveries(await this.storage.installationId());
      return !this.closed && revision===this.receiptRevision && await this.storage.owner()===this.userId ? data.items : null;
    } catch {return null;}
  }
  async schedulerDiagnostics() {
    const [config, recent] = await Promise.allSettled([this.api.backgroundStatus?.() ?? Promise.reject(), this.api.backgroundHistory?.() ?? Promise.reject()]);
    return { enabled: config.status === 'fulfilled' ? config.value.enabled : null,
      runs: recent.status === 'fulfilled' ? recent.value.items.filter(run => run.kind === 'briefing' || run.kind === 'reminder').sort((a,b) => Date.parse(b.scheduledAt) - Date.parse(a.scheduledAt)).slice(0, 8) : null };
  }
  receivedAt() { return this.lastReceivedAt; }
  constructor(private readonly api: PushApi, private readonly storage: PushStorage, private readonly native: PushNative,
    private readonly userId: string, private readonly message: (event?: PushEvent) => void) {}

  private queue<T>(work: () => Promise<T>): Promise<T> {
    const run = (nativeQueues.get(this.native) ?? Promise.resolve()).then(work, work);
    nativeQueues.set(this.native, run.catch(() => undefined));
    return run;
  }
  private watch() {
    if (this.unsubscribe || this.closed) return;
    this.unsubscribe = this.native.subscribe(() => {
      if (this.syncFlight) {
        if (this.refreshPending) return;
        this.refreshPending = true;
        void this.syncFlight.catch(() => undefined).then(() => {
          this.refreshPending = false;
          if (!this.closed) void this.sync().catch(() => undefined);
        });
      } else void this.sync().catch(() => undefined);
    }, event => {
      if (!this.closed) {
        this.lastReceivedAt = new Date().toISOString();
        if (this.testState?.testId && event?.kind === 'test' && event.testId === this.testState.testId) {
          this.testState = { ...this.testState, receivedAt: this.lastReceivedAt, display: event.display ?? (event.opened ? 'system_opened' : 'unknown') };
        }
        this.changed();
        this.message(event);
        if (this.native.receiptHistory) void this.storage.installationId().then(id => this.loadReceipts(id)).catch(() => undefined);
      }
    });
  }
  async status() {
    const backend = await this.api.notificationStatus().then(r => r.enabled ? 'enabled' as const : 'disabled' as const).catch(() => 'unavailable' as const);
    const enabled = backend === 'enabled';
    const available = this.native.available();
    const optedIn = await this.storage.owner() === this.userId;
    const permission = (available || this.native.platform === 'android') ? await this.native.permission(false).catch(() => null) : null;
    const registration = this.closed || !optedIn ? 'disabled' as const
      : backend === 'unavailable' || !available ? 'unavailable' as const
      : !enabled ? 'disabled' as const
      : await Promise.resolve().then(async () => (await this.api.notificationRegistration(await this.storage.installationId())).registered ? 'registered' as const : 'unregistered' as const).catch(() => 'unavailable' as const);
    const registered = registration === 'registered';
    const channels = this.native.channels ? await this.native.channels().catch(() => null) : null;
    return { enabled, backend, available, optedIn, permission, registered, registration, ...(channels ? { channels } : {}) };
  }
  private async registerCurrent(replace = false, enabling = false) {
    if (this.closed) throw Error('Session closed.');
    const id = await this.storage.installationId();
    if (this.closed) throw Error('Session closed.');
    if (replace) await this.native.clearReceipts?.();
    const token = await (replace ? this.native.token(true) : this.native.token());
    if (this.closed) throw Error('Session closed.');
    const tracked = this.native.tracked?.() === true;
    const result = tracked ? await this.api.registerNotification(id, token, this.native.platform, true) : await this.api.registerNotification(id, token, this.native.platform);
    if (!result.registered) throw Error('Notification registration was not confirmed.');
    if (this.closed) throw Error('Session closed.');
    if (enabling) await this.storage.setOwner(this.userId);
    if (this.closed) throw Error('Session closed.');
    if (tracked) {
      if (!result.deliveryBinding) throw Error('Receipt tracking requires an updated backend.');
      this.receiptRevision++;
      await this.native.configureReceipts?.(id, result.deliveryBinding);
      if (this.closed) { await this.native.clearReceipts?.(); throw Error('Session closed.'); }
      await this.loadReceipts(id);
    }
    return id;
  }

  enable() { return this.queue(async () => {
    if (this.closed || !(await this.api.notificationStatus()).enabled || !this.native.available()) throw Error('Notifications require a configured native Firebase build and backend.');
    if (this.closed) throw Error('Session closed.');
    if (!await this.native.permission(true)) throw Error('Notification permission was not granted.');
    if (this.closed) throw Error('Session closed.');
    const owner = await this.storage.owner();
    if (this.closed) throw Error('Session closed.');
    if (owner !== null && owner !== this.userId) {
      await this.native.stop();
      await this.storage.setOwner(null);
    }
    try {
      if (owner !== this.userId) await this.native.clearReceipts?.();
      await this.registerCurrent(false, true);
      this.watch();
    } catch (e) {
      await this.disableWork().catch(() => undefined);
      throw e;
    }
  }); }
  sync() {
    // Screen focus, AppState and token-refresh callbacks can arrive together.
    // Share the same in-flight registration instead of flooding the API.
    if (this.syncFlight) return this.syncFlight;
    const flight = this.queue(async () => {
      if (this.closed) return;
      const owner = await this.storage.owner();
      if (this.closed) return;
      if (owner !== this.userId) {
        await this.native.clearReceipts?.();
        if (owner !== null) { if (this.native.available()) await this.native.stop(); await this.storage.setOwner(null); }
        return;
      }
      if (!this.native.available()) return;
      if (!await this.native.permission(false)) { await this.disableWork(); return; }
      // Resume the receipt listener even if the network is temporarily offline.
      this.watch();
      if (this.native.receiptHistory) await this.loadReceipts(await this.storage.installationId());
      if (!(await this.api.notificationStatus()).enabled) { await this.disableWork(); return; }
      await this.registerCurrent();
    });
    this.syncFlight = flight;
    void flight.finally(() => { if (this.syncFlight === flight) this.syncFlight = undefined; }).catch(() => undefined);
    return flight;
  }
  repair() {
    return this.queue(async () => {
      if (this.closed || await this.storage.owner() !== this.userId) throw Error('Enable notifications first.');
      if (!await this.native.permission(false)) throw Error('Notification permission is blocked. Open device settings.');
      if (!(await this.api.notificationStatus()).enabled || !this.native.available()) throw Error('FCM is unavailable.');
      if (this.closed) throw Error('Session closed.');
      // Explicit user repair replaces an SDK token rather than blindly
      // re-registering the same potentially invalid token. No automatic rotation.
      this.testState = null; this.lastReceivedAt = null; this.receipts = []; this.receiptRevision++; this.uploaded.clear(); this.changed();
      this.watch();
      await this.registerCurrent(true);
    });
  }
  localTest(briefing: boolean) {
    return this.queue(async () => {
      if (this.closed || this.native.platform !== 'android' || !this.native.localTest) throw Error('Local test requires the updated Android build.');
      if (!await this.native.permission(false)) throw Error('Allow notifications in device settings first.');
      if (this.closed) throw Error('Session closed.');
      if (!await this.native.localTest(briefing)) throw Error('Android did not accept this local alert. Check the notification channel.');
    });
  }
  private async disableWork() {
    this.unsubscribe?.(); this.unsubscribe = undefined;
    this.testState = null; this.lastReceivedAt = null; this.receipts = []; this.receiptRevision++; this.uploaded.clear(); this.changed();
    let ok = true;
    try { await this.storage.setOwner(null); } catch { ok = false; }
    try { await this.native.clearReceipts?.(); } catch { ok = false; }
    // Stop local delivery even if the backend is offline.
    try { if (this.native.available()) await this.native.stop(); } catch { ok = false; }
    try { await this.api.removeNotification(await this.storage.installationId()); } catch { ok = false; }
    if (!ok) throw Error('Notification disable could not be fully confirmed. Retry or disable notifications in device settings.');
  }
  disable() { return this.queue(async () => { if (!this.closed) await this.disableWork(); }); }
  test() { return this.queue(async () => {
    if (this.closed || await this.storage.owner() !== this.userId) throw Error('Enable notifications first.');
    if (!await this.native.permission(false)) throw Error('Notification permission is blocked. Open device settings.');
    // Refresh to the *current* SDK token before testing; do not trust a stale
    // backend registration just because the previous FCM request was accepted.
    this.watch();
    const id = await this.registerCurrent();
    const testId = this.native.testId?.() ?? null;
    this.testState = { testId, startedAt: new Date().toISOString(), acceptance: 'sending', correlated: false, receivedAt: null, display: 'unknown' };
    this.changed();
    try {
      const result = testId ? await this.api.testNotification(id, testId) : await this.api.testNotification(id);
      if (this.closed) throw Error('Session closed.');
      if (!result.accepted) throw Error('FCM did not confirm acceptance of the test.');
      this.testState = { ...this.testState, acceptance: 'accepted', correlated: !!testId && result.testId === testId };
      this.changed();
      return result;
    } catch (error) {
      if (!this.closed && this.testState) { this.testState = { ...this.testState, acceptance: 'unconfirmed' }; this.changed(); }
      throw error;
    }
  }); }
  // Stop future operations immediately; authenticated logout revokes the server-side family.
  async signOut() {
    this.close();
    await this.queue(async () => { if (await this.storage.owner() === this.userId) await this.disableWork(); }).catch(() => undefined);
  }
  close() {
    this.closed = true; this.testState = null; this.lastReceivedAt = null; this.receipts = []; this.receiptRevision++; this.uploaded.clear(); this.observers.clear();
    this.unsubscribe?.(); this.unsubscribe = undefined;
  }
}

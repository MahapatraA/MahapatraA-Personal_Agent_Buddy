export type PlatformName = 'android' | 'ios';
export interface PushApi {
  notificationStatus(): Promise<{ enabled: boolean }>;
  notificationRegistration(id: string): Promise<{ registered: boolean }>;
  registerNotification(id: string, token: string, platform: PlatformName): Promise<{ registered: boolean }>;
  removeNotification(id: string): Promise<{ registered: boolean }>;
  testNotification(id: string): Promise<{ accepted: boolean }>;
}
export interface PushStorage {
  installationId(): Promise<string>;
  owner(): Promise<string | null>;
  setOwner(owner: string | null): Promise<void>;
}
export type PushEvent = { kind: 'briefing_voice' | 'update'; opened: boolean };
export type PushChannels = { systemEnabled: boolean; updates: string; briefings: string };
export interface PushNative {
  available(): boolean;
  platform: PlatformName;
  permission(prompt: boolean): Promise<boolean>;
  token(): Promise<string>;
  channels?(): Promise<PushChannels | null>;
  stop(): Promise<void>;
  subscribe(refresh: () => void, message: (event?: PushEvent) => void): () => void;
}

// Native Firebase has one token and one owner on the device; serialize across account managers.
const nativeQueues = new WeakMap<PushNative, Promise<unknown>>();
export class PushManager {
  private unsubscribe?: () => void;
  private closed = false;
  private lastReceivedAt: string | null = null;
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
    this.unsubscribe = this.native.subscribe(() => { void this.sync().catch(() => undefined); }, event => {
      if (!this.closed) { this.lastReceivedAt = new Date().toISOString(); this.message(event); }
    });
  }
  async status() {
    const enabled = (await this.api.notificationStatus()).enabled;
    const available = this.native.available();
    const optedIn = await this.storage.owner() === this.userId;
    const registered = !this.closed && enabled && available && optedIn && (await this.api.notificationRegistration(await this.storage.installationId())).registered;
    const channels = available && this.native.channels ? await this.native.channels().catch(() => null) : null;
    return { enabled, available, optedIn, registered, ...(channels ? { channels } : {}) };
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
    const id = await this.storage.installationId();
    if (this.closed) throw Error('Session closed.');
    try {
      const token = await this.native.token();
      if (this.closed) throw Error('Session closed.');
      if (!(await this.api.registerNotification(id, token, this.native.platform)).registered) throw Error('Notification registration was not confirmed.');
      if (this.closed) throw Error('Session closed.');
      await this.storage.setOwner(this.userId);
      if (this.closed) throw Error('Session closed.');
      this.watch();
    } catch (e) {
      await this.disableWork().catch(() => undefined);
      throw e;
    }
  }); }
  sync() { return this.queue(async () => {
    if (this.closed) return;
    const owner = await this.storage.owner();
    if (this.closed) return;
    if (owner !== this.userId) {
      if (owner !== null) { if (this.native.available()) await this.native.stop(); await this.storage.setOwner(null); }
      return;
    }
    if (!this.native.available()) return;
    if (!(await this.api.notificationStatus()).enabled || !await this.native.permission(false)) {
      await this.disableWork(); return;
    }
    if (this.closed) return;
    const id = await this.storage.installationId();
    if (this.closed) return;
    const token = await this.native.token();
    if (this.closed) return;
    if (!(await this.api.registerNotification(id, token, this.native.platform)).registered) throw Error('Notification registration was not confirmed.');
    this.watch();
  }); }
  private async disableWork() {
    this.unsubscribe?.(); this.unsubscribe = undefined;
    let ok = true;
    try { await this.storage.setOwner(null); } catch { ok = false; }
    // Stop local delivery even if the backend is offline.
    try { if (this.native.available()) await this.native.stop(); } catch { ok = false; }
    try { await this.api.removeNotification(await this.storage.installationId()); } catch { ok = false; }
    if (!ok) throw Error('Notification disable could not be fully confirmed. Retry or disable notifications in device settings.');
  }
  disable() { return this.queue(async () => { if (!this.closed) await this.disableWork(); }); }
  test() { return this.queue(async () => {
    if (this.closed || await this.storage.owner() !== this.userId) throw Error('Enable notifications first.');
    const id = await this.storage.installationId();
    if (this.closed) throw Error('Session closed.');
    const result = await this.api.testNotification(id);
    if (!result.accepted) throw Error('FCM did not confirm acceptance of the test.');
    return result;
  }); }
  // Stop future operations immediately; authenticated logout revokes the server-side family.
  async signOut() {
    this.close();
    await this.queue(async () => { if (await this.storage.owner() === this.userId) await this.disableWork(); }).catch(() => undefined);
  }
  close() {
    this.closed = true;
    this.unsubscribe?.(); this.unsubscribe = undefined;
  }
}

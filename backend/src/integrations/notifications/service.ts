import { createHmac, randomUUID } from 'node:crypto';
import { HttpError } from '../../errors/http-error';
import { fcmConfig, openToken, sealToken, tokenHash, type FcmConfig } from './config';
import { FcmClient, type NotificationKind, type DeliveryResult } from './fcm';
import { DatabaseDeviceStore, type DeviceSession, type DeviceStore, type DeviceRecord, type DeviceReceipt } from './repository';

export type TestFailure = 'unregistered' | 'sender_mismatch' | 'authorization_failed' | 'quota' | 'unavailable' | 'failed' | 'not_registered';
export class NotificationTestError extends HttpError {
  constructor(status: number, message: string, readonly diagnostic: TestFailure) { super(status, message); }
}
const binding = (device: DeviceSession & { installationId: string }) => 'buddy-fcm-v1:' + device.userId + ':' + device.familyId + ':' + device.installationId;
// A non-authorizing opaque delivery epoch, scoped to the active family, installation and token.
const deliveryBinding = (device: DeviceSession & { installationId: string; tokenHash: string }, cfg: FcmConfig) =>
  createHmac('sha256', cfg.tokenKey).update('buddy-push-v1:' + binding(device) + ':' + device.tokenHash).digest('hex');
export class NotificationService {
  private cached?: { cfg: FcmConfig; client: Pick<FcmClient, 'send'> };
  constructor(private readonly store: DeviceStore = new DatabaseDeviceStore(),
    private readonly configuration: () => FcmConfig | null = fcmConfig,
    private readonly factory: (cfg: FcmConfig) => Pick<FcmClient, 'send'> = cfg => new FcmClient(cfg),
    private readonly now: () => Date = () => new Date()) {}
  status() { return { enabled: !!this.configuration() }; }
  private config() { const cfg = this.configuration(); if (!cfg) throw new HttpError(503, 'Push notifications are not configured.'); return cfg; }
  private client(cfg: FcmConfig) {
    if (!this.cached || this.cached.cfg.projectId !== cfg.projectId || this.cached.cfg.clientEmail !== cfg.clientEmail || this.cached.cfg.privateKey !== cfg.privateKey)
      this.cached = { cfg, client: this.factory(cfg) };
    return this.cached.client;
  }
  async register(session: DeviceSession, installationId: string, input: { token: string; platform: 'android' | 'ios'; tracked?: boolean }) {
    const cfg = this.config();
    await this.store.register(session, { installationId, platform: input.platform, tokenHash: tokenHash(input.token),
      tracked: input.platform === 'android' && input.tracked === true, tokenCiphertext: sealToken(input.token, cfg.tokenKey, binding({ ...session, installationId })) }, this.now());
    return { registered: true, ...(input.platform === 'android' && input.tracked ? { deliveryBinding: deliveryBinding({ ...session, installationId, tokenHash: tokenHash(input.token) }, cfg) } : {}) };
  }
  async registration(session: DeviceSession, installationId: string) {
    return { registered: !!await this.store.owned(session, installationId, this.now()) };
  }
  async remove(session: DeviceSession, installationId: string) {
    await this.store.remove(session, installationId);
    return { registered: false };
  }
  private async deliver(device: DeviceRecord, kind: NotificationKind, cfg: FcmConfig, testId?: string, expiresAt?: Date, deliveryId?: string, authorized?: () => Promise<boolean>): Promise<DeliveryResult> {
    let token: string;
    try { token = openToken(device.tokenCiphertext, cfg.tokenKey, binding(device)); } catch { return 'failed'; }
    const current = async () => {
      try {
        if (authorized && !await authorized()) return false;
        const live = await this.store.owned(device, device.installationId, this.now());
        return !!live && live.tokenHash === device.tokenHash && live.tracked === device.tracked;
      } catch { return false; }
    };
    if (!await current()) return 'failed';
    const reservation = await this.store.reserve(device, kind, deliveryId ?? testId ?? randomUUID(), this.now());
    if (!reservation) return 'failed';
    if (!reservation.fresh) return reservation.status === 'pending' ? 'failed' : reservation.status;
    if (!await current()) { await this.store.finish(reservation.id, 'failed'); return 'failed'; }
    let outcome: DeliveryResult;
    try { outcome = device.tracked ? await this.client(cfg).send(token, kind, testId, expiresAt, {
      binding: deliveryBinding(device, cfg), id: reservation.id, current
    }) : expiresAt ? await this.client(cfg).send(token, kind, undefined, expiresAt) : testId ? await this.client(cfg).send(token, kind, testId) : await this.client(cfg).send(token, kind); }
    catch { outcome = 'failed'; }
    await this.store.finish(reservation.id, outcome);
    if (outcome === 'unregistered') await this.store.prune(device);
    return outcome;
  }
  async test(session: DeviceSession, installationId: string, testId?: string) {
    const cfg = this.config(), device = await this.store.owned(session, installationId, this.now());
    if (!device) throw new NotificationTestError(404, 'No active notification registration.', 'not_registered');
    const result = await this.deliver(device, 'test', cfg, testId);
    if (result === 'unregistered') throw new NotificationTestError(409, 'Device token expired. Enable notifications again.', 'unregistered');
    if (result === 'sender_mismatch') throw new NotificationTestError(409, 'Firebase project mismatch. The APK and backend must use the same Firebase project.', 'sender_mismatch');
    if (result === 'authorization_failed') throw new NotificationTestError(502, 'Firebase authorization failed. Check the backend or platform messaging credentials and IAM permissions.', 'authorization_failed');
    if (result === 'quota') throw new NotificationTestError(429, 'Firebase is rate limiting notifications. Wait before trying again.', 'quota');
    if (result === 'unavailable') throw new NotificationTestError(503, 'Firebase messaging is temporarily unavailable. Try again later.', 'unavailable');
    if (result !== 'accepted') throw new NotificationTestError(502, 'Notification could not be accepted by FCM.', 'failed');
    return { accepted: true, ...(testId ? { testId } : {}) };
  }
  async receipts(session: DeviceSession, installationId: string, records: DeviceReceipt[]) {
    await this.store.receipts(session, installationId, records, this.now());
    return { saved: true };
  }
  async deliveries(session: DeviceSession, installationId: string) {
    return { items: await this.store.deliveries(session, installationId, this.now()) };
  }
  /** Trusted backend callers only. Payloads are fixed and contain no personal data. */
  async sendUpdate(userId: string, kind: Exclude<NotificationKind, 'test'> = 'update', expiresAt?: Date, deliveryId?: string, authorized?: () => Promise<boolean>) {
    const cfg = this.configuration();
    if (!cfg || (expiresAt && expiresAt <= this.now())) return { attempted: 0, accepted: 0 }; // Disabled: definitely no delivery attempt.
    const devices = await this.store.active(userId, this.now());
    const outcomes = await Promise.all(devices.map(d => this.deliver(d, kind, cfg, undefined, expiresAt, deliveryId, authorized).catch(() => 'failed' as const)));
    return { attempted: outcomes.length, accepted: outcomes.filter(v => v === 'accepted').length };
  }
}

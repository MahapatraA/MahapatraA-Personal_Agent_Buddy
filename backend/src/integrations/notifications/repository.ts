import { and, count, desc, eq, exists, gt, isNull, lte, ne, notExists, or, sql } from 'drizzle-orm';
import { getDatabase, type Database, type DatabaseExecutor } from '../../db/client';
import { notificationDevices, notificationDeliveries, backgroundJobs, refreshTokens, users } from '../../db/schema';
import { HttpError } from '../../errors/http-error';
import { isUniqueViolation } from '../../errors/pg-error';
import { lockRefreshFamily } from '../../repositories/refresh-token.repository';

export interface DeviceSession { userId: string; familyId: string }
export type DeviceRecord = typeof notificationDevices.$inferSelect;
import type { DeliveryResult, NotificationKind } from './fcm';
import { MAX_DELIVERY_ATTEMPTS, retryKey, retrySourceAuthorized, type RetrySchedule } from './retry-policy';
import type { BackgroundJob } from '../../jobs/repository';
export type ClaimedDelivery = { device: DeviceRecord; delivery: typeof notificationDeliveries.$inferSelect; source: BackgroundJob };
export type DeviceReceipt = { deliveryId: string; receivedAt: number; display: 'posted' | 'blocked' | 'unavailable' | 'unknown' };
export type DeliveryReservation = { id: string; fresh: boolean; status: DeliveryResult | 'pending' };
export type DeliveryView = { id: string; kind: NotificationKind; status: DeliveryResult | 'pending'; createdAt: Date; receivedAt: Date | null; display: DeviceReceipt['display'] | null; retryAt?: Date | null; attempts?: number };
export type DeviceInput = Pick<DeviceRecord, 'installationId' | 'platform' | 'tokenHash' | 'tokenCiphertext'> & { tracked?: boolean };
const cutoff = (now: Date) => new Date(now.getTime() - 30 * 86400000);
function activeSession(db: DatabaseExecutor, now: Date) {
  return db.select({ id: refreshTokens.id }).from(refreshTokens).where(and(
    eq(refreshTokens.userId, notificationDevices.userId), eq(refreshTokens.familyId, notificationDevices.familyId),
    isNull(refreshTokens.revokedAt), gt(refreshTokens.expiresAt, now)));
}
async function requireSession(db: DatabaseExecutor, session: DeviceSession, now: Date) {
  const [active] = await db.select({ id: refreshTokens.id }).from(refreshTokens).where(and(
    eq(refreshTokens.userId, session.userId), eq(refreshTokens.familyId, session.familyId),
    isNull(refreshTokens.revokedAt), gt(refreshTokens.expiresAt, now))).limit(1);
  if (!active) throw new HttpError(401, 'Notification session expired.');
}
export interface DeviceStore {
  register(session: DeviceSession, input: DeviceInput, now: Date): Promise<void>;
  owned(session: DeviceSession, installationId: string, now: Date): Promise<DeviceRecord | null>;
  remove(session: DeviceSession, installationId: string): Promise<void>;
  active(userId: string, now: Date): Promise<DeviceRecord[]>;
  prune(device: DeviceRecord): Promise<void>;
  reserve(device: DeviceRecord, kind: NotificationKind, requestId: string, now: Date): Promise<DeliveryReservation | null>;
  finish(id: string, status: DeliveryResult, retry?: RetrySchedule): Promise<void>;
  claimRetry(id: string, attempt: number, now: Date): Promise<ClaimedDelivery | null>;
  retrySource(id: string): Promise<BackgroundJob | null>;
  receipts(session: DeviceSession, installationId: string, records: DeviceReceipt[], now: Date): Promise<void>;
  deliveries(session: DeviceSession, installationId: string, now: Date): Promise<DeliveryView[]>;
}
export class DatabaseDeviceStore implements DeviceStore {
  constructor(private readonly database: () => Database = getDatabase) {}

  async register(session: DeviceSession, input: DeviceInput, now: Date) {
    try {
      await this.database().transaction(async tx => {
        // Same lock used by logout and refresh-token replay revocation.
        await lockRefreshFamily(tx, session.familyId);
        await requireSession(tx, session, now);
        await tx.select({ id: users.id }).from(users).where(eq(users.id, session.userId)).for('update');
        const [total] = await tx.select({ value: count() }).from(notificationDevices).where(and(eq(notificationDevices.userId, session.userId),
          ne(notificationDevices.installationId, input.installationId)));
        if (total.value >= 10) throw new HttpError(409, 'Device limit reached. Disable an older device or sign out.');
        const values = { ...input, ...session, tracked: input.tracked ?? false, updatedAt: now };
        const [registered] = await tx.insert(notificationDevices).values(values).onConflictDoUpdate({
          target: notificationDevices.installationId, set: values, setWhere: eq(notificationDevices.userId, session.userId)
        }).returning({ installationId: notificationDevices.installationId });
        if (!registered) throw new HttpError(409, 'Installation belongs to another account.');
        await tx.delete(notificationDeliveries).where(and(eq(notificationDeliveries.installationId, input.installationId),
          ne(notificationDeliveries.familyId, session.familyId)));
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw new HttpError(409, 'Device token is already registered to another installation.');
      throw e;
    }
  }
  async owned(session: DeviceSession, installationId: string, now: Date) {
    const db = this.database();
    await requireSession(db, session, now);
    const [row] = await db.select().from(notificationDevices).where(and(
      eq(notificationDevices.userId, session.userId), eq(notificationDevices.familyId, session.familyId),
      eq(notificationDevices.installationId, installationId), gt(notificationDevices.updatedAt, cutoff(now)), exists(activeSession(db, now))));
    return row ?? null;
  }
  async remove(session: DeviceSession, installationId: string) {
    await this.database().delete(notificationDevices).where(and(
      eq(notificationDevices.userId, session.userId), eq(notificationDevices.familyId, session.familyId), eq(notificationDevices.installationId, installationId)));
  }
  async active(userId: string, now: Date) {
    const db = this.database();
    return db.select().from(notificationDevices).where(and(eq(notificationDevices.userId, userId),
      gt(notificationDevices.updatedAt, cutoff(now)), exists(activeSession(db, now)))).limit(10);
  }
  private identity(device: DeviceRecord) {
    return and(eq(notificationDevices.installationId, device.installationId), eq(notificationDevices.userId, device.userId),
      eq(notificationDevices.familyId, device.familyId), eq(notificationDevices.tokenHash, device.tokenHash),
      eq(notificationDevices.tracked, device.tracked));
  }
  async reserve(device: DeviceRecord, kind: NotificationKind, requestId: string, now: Date) {
    return this.database().transaction(async tx => {
      await lockRefreshFamily(tx, device.familyId);
      await requireSession(tx, device, now);
      const [live] = await tx.select({ id: notificationDevices.installationId }).from(notificationDevices)
        .where(and(this.identity(device), gt(notificationDevices.updatedAt, cutoff(now)))).for('update');
      if (!live) return null;
      const key = { installationId: device.installationId, familyId: device.familyId, kind, requestId };
      const [fresh] = await tx.insert(notificationDeliveries).values({ ...key, tokenHash: device.tokenHash, tracked: device.tracked, createdAt: now, lastAttemptAt: now })
        .onConflictDoNothing().returning({ id: notificationDeliveries.id, status: notificationDeliveries.status });
      if (fresh) return { ...fresh, fresh: true };
      const [existing] = await tx.select({ id: notificationDeliveries.id, status: notificationDeliveries.status }).from(notificationDeliveries)
        .where(and(eq(notificationDeliveries.installationId, key.installationId), eq(notificationDeliveries.familyId, key.familyId),
          eq(notificationDeliveries.kind, kind), eq(notificationDeliveries.requestId, requestId)));
      return existing ? { ...existing, fresh: false } : null;
    });
  }
  async finish(id: string, status: DeliveryResult, retry?: RetrySchedule) {
    await this.database().transaction(async tx => {
      const [row] = await tx.select().from(notificationDeliveries).where(and(eq(notificationDeliveries.id,id),
        eq(notificationDeliveries.status,'pending'))).for('update');
      if (!row) return;
      // A receipt is positive evidence of an actual delivery, not a retry opportunity.
      let eligible = false;
      if (retry && !row.receivedAt && (status === 'quota' || status === 'unavailable') &&
          retry.attempt === row.attempts + 1 && retry.attempt <= MAX_DELIVERY_ATTEMPTS && retry.at < retry.deadline) {
        const [source] = await tx.select().from(backgroundJobs).where(eq(backgroundJobs.id,row.requestId));
        const [device] = await tx.select().from(notificationDevices).where(and(eq(notificationDevices.installationId,row.installationId),
          eq(notificationDevices.familyId,row.familyId),eq(notificationDevices.tokenHash,row.tokenHash),eq(notificationDevices.tracked,row.tracked)));
        eligible = !!source && !!device && retrySourceAuthorized(source,device.userId,row.kind,retry.deadline,retry.at);
      }
      await tx.update(notificationDeliveries).set({ status, retryAt: eligible ? retry!.at : null,
        ...(eligible ? { expiresAt: retry!.deadline } : {}) }).where(eq(notificationDeliveries.id,id));
      if (eligible) await tx.insert(backgroundJobs).values({ kind:'notification_retry', scheduleKey:retryKey(id,retry!.attempt),
        scheduledAt:retry!.at,nextAttemptAt:retry!.at,maxAttempts:3 }).onConflictDoNothing();
    });
  }
  async retrySource(id: string) {
    const [row] = await this.database().select().from(backgroundJobs).where(eq(backgroundJobs.id,id));
    return row ?? null;
  }
  async claimRetry(id: string, attempt: number, now: Date): Promise<ClaimedDelivery | null> {
    if (!Number.isInteger(attempt) || attempt < 2 || attempt > MAX_DELIVERY_ATTEMPTS) return null;
    return this.database().transaction(async tx => {
      const [hint] = await tx.select().from(notificationDeliveries).where(eq(notificationDeliveries.id,id));
      if (!hint) return null;
      await lockRefreshFamily(tx,hint.familyId);
      // Lock order matches registration/revocation (family -> device -> delivery).
      const [device] = await tx.select().from(notificationDevices).where(and(eq(notificationDevices.installationId,hint.installationId),
        eq(notificationDevices.familyId,hint.familyId),eq(notificationDevices.tokenHash,hint.tokenHash),eq(notificationDevices.tracked,hint.tracked),
        gt(notificationDevices.updatedAt,cutoff(now)),exists(activeSession(tx,now)))).for('update');
      const [row] = await tx.select().from(notificationDeliveries).where(eq(notificationDeliveries.id,id)).for('update');
      if (!row || !row.retryAt || row.retryAt > now || row.attempts + 1 !== attempt ||
          (row.status !== 'quota' && row.status !== 'unavailable')) return null;
      const [source] = await tx.select().from(backgroundJobs).where(eq(backgroundJobs.id,row.requestId));
      if (!device || !source || row.receivedAt || !row.expiresAt || !retrySourceAuthorized(source,device.userId,row.kind,row.expiresAt,now)) {
        await tx.update(notificationDeliveries).set({ retryAt:null }).where(eq(notificationDeliveries.id,id));
        return null;
      }
      const [delivery] = await tx.update(notificationDeliveries).set({status:'pending',attempts:attempt,lastAttemptAt:now,retryAt:null})
        .where(eq(notificationDeliveries.id,id)).returning();
      // An interrupted in-flight attempt remains pending/ambiguous; no lease replay.
      return {device,delivery,source};
    });
  }
  async receipts(session: DeviceSession, installationId: string, records: DeviceReceipt[], now: Date) {
    await this.database().transaction(async tx => {
      await lockRefreshFamily(tx, session.familyId);
      await requireSession(tx, session, now);
      const [device] = await tx.select().from(notificationDevices).where(and(eq(notificationDevices.installationId, installationId),
        eq(notificationDevices.userId, session.userId), eq(notificationDevices.familyId, session.familyId),
        eq(notificationDevices.tracked, true), gt(notificationDevices.updatedAt, cutoff(now)))).for('update');
      if (!device) throw new HttpError(404, 'No active tracked notification registration.');
      for (const record of records) {
        const at = new Date(record.receivedAt);
        if (at.getTime() > now.getTime() + 60000) continue;
        // Only a known delivery to this exact authorized token/family can be acknowledged.
        // First observation wins; unknown or other-account IDs have no effect.
        await tx.update(notificationDeliveries).set({ receivedAt: at, display: record.display }).where(and(
          eq(notificationDeliveries.id, record.deliveryId), eq(notificationDeliveries.installationId, installationId),
          eq(notificationDeliveries.familyId, session.familyId), eq(notificationDeliveries.tokenHash, device.tokenHash),
          isNull(notificationDeliveries.receivedAt), lte(sql<Date>`coalesce(${notificationDeliveries.lastAttemptAt}, ${notificationDeliveries.createdAt})`, new Date(at.getTime() + 60000)),
          gt(sql<Date>`coalesce(${notificationDeliveries.lastAttemptAt}, ${notificationDeliveries.createdAt})`, new Date(at.getTime() - 420000))));
      }
    });
  }
  async deliveries(session: DeviceSession, installationId: string, now: Date) {
    const device = await this.owned(session, installationId, now);
    if (!device) throw new HttpError(404, 'No active notification registration.');
    return this.database().select({ id: notificationDeliveries.id, kind: notificationDeliveries.kind,
      status: notificationDeliveries.status, createdAt: notificationDeliveries.createdAt, receivedAt: notificationDeliveries.receivedAt,
      display: notificationDeliveries.display, retryAt: notificationDeliveries.retryAt, attempts: notificationDeliveries.attempts }).from(notificationDeliveries)
      .where(and(eq(notificationDeliveries.installationId, installationId), eq(notificationDeliveries.familyId, session.familyId),
        eq(notificationDeliveries.tokenHash, device.tokenHash))).orderBy(desc(notificationDeliveries.createdAt)).limit(30);
  }
  async prune(device: DeviceRecord) {
    // A late UNREGISTERED response must not remove a rotated/rebound token.
    await this.database().delete(notificationDevices).where(and(eq(notificationDevices.installationId, device.installationId),
      eq(notificationDevices.userId, device.userId), eq(notificationDevices.familyId, device.familyId), eq(notificationDevices.tokenHash, device.tokenHash), eq(notificationDevices.updatedAt, device.updatedAt)));
  }
}
export async function cleanupNotificationDevices(db: Database, now = new Date()) {
  await db.delete(notificationDeliveries).where(lte(notificationDeliveries.createdAt, cutoff(now)));
  return db.delete(notificationDevices).where(or(lte(notificationDevices.updatedAt, cutoff(now)), notExists(activeSession(db, now))));
}

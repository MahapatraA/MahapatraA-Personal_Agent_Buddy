import { and, count, desc, eq, exists, gt, isNull, lte, ne, notExists, or } from 'drizzle-orm';
import { getDatabase, type Database, type DatabaseExecutor } from '../../db/client';
import { notificationDevices, notificationDeliveries, refreshTokens, users } from '../../db/schema';
import { HttpError } from '../../errors/http-error';
import { isUniqueViolation } from '../../errors/pg-error';
import { lockRefreshFamily } from '../../repositories/refresh-token.repository';

export interface DeviceSession { userId: string; familyId: string }
export type DeviceRecord = typeof notificationDevices.$inferSelect;
import type { DeliveryResult, NotificationKind } from './fcm';
export type DeviceReceipt = { deliveryId: string; receivedAt: number; display: 'posted' | 'blocked' | 'unavailable' | 'unknown' };
export type DeliveryReservation = { id: string; fresh: boolean; status: DeliveryResult | 'pending' };
export type DeliveryView = { id: string; kind: NotificationKind; status: DeliveryResult | 'pending'; createdAt: Date; receivedAt: Date | null; display: DeviceReceipt['display'] | null };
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
  finish(id: string, status: DeliveryResult): Promise<void>;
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
      const [fresh] = await tx.insert(notificationDeliveries).values({ ...key, tokenHash: device.tokenHash, createdAt: now })
        .onConflictDoNothing().returning({ id: notificationDeliveries.id, status: notificationDeliveries.status });
      if (fresh) return { ...fresh, fresh: true };
      const [existing] = await tx.select({ id: notificationDeliveries.id, status: notificationDeliveries.status }).from(notificationDeliveries)
        .where(and(eq(notificationDeliveries.installationId, key.installationId), eq(notificationDeliveries.familyId, key.familyId),
          eq(notificationDeliveries.kind, kind), eq(notificationDeliveries.requestId, requestId)));
      return existing ? { ...existing, fresh: false } : null;
    });
  }
  async finish(id: string, status: DeliveryResult) {
    await this.database().update(notificationDeliveries).set({ status }).where(and(eq(notificationDeliveries.id, id), eq(notificationDeliveries.status, 'pending')));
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
          isNull(notificationDeliveries.receivedAt), lte(notificationDeliveries.createdAt, new Date(at.getTime() + 60000)),
          gt(notificationDeliveries.createdAt, new Date(at.getTime() - 420000))));
      }
    });
  }
  async deliveries(session: DeviceSession, installationId: string, now: Date) {
    const device = await this.owned(session, installationId, now);
    if (!device) throw new HttpError(404, 'No active notification registration.');
    return this.database().select({ id: notificationDeliveries.id, kind: notificationDeliveries.kind,
      status: notificationDeliveries.status, createdAt: notificationDeliveries.createdAt, receivedAt: notificationDeliveries.receivedAt,
      display: notificationDeliveries.display }).from(notificationDeliveries)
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

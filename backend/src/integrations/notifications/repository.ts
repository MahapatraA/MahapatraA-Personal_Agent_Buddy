import { and, count, eq, exists, gt, isNull, lte, ne, notExists, or } from 'drizzle-orm';
import { getDatabase, type Database, type DatabaseExecutor } from '../../db/client';
import { notificationDevices, refreshTokens, users } from '../../db/schema';
import { HttpError } from '../../errors/http-error';
import { isUniqueViolation } from '../../errors/pg-error';
import { lockRefreshFamily } from '../../repositories/refresh-token.repository';

export interface DeviceSession { userId: string; familyId: string }
export type DeviceRecord = typeof notificationDevices.$inferSelect;
export type DeviceInput = Pick<DeviceRecord, 'installationId' | 'platform' | 'tokenHash' | 'tokenCiphertext'>;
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
        const values = { ...input, ...session, updatedAt: now };
        const [registered] = await tx.insert(notificationDevices).values(values).onConflictDoUpdate({
          target: notificationDevices.installationId, set: values, setWhere: eq(notificationDevices.userId, session.userId)
        }).returning({ installationId: notificationDevices.installationId });
        if (!registered) throw new HttpError(409, 'Installation belongs to another account.');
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
  async prune(device: DeviceRecord) {
    // A late UNREGISTERED response must not remove a rotated/rebound token.
    await this.database().delete(notificationDevices).where(and(eq(notificationDevices.installationId, device.installationId),
      eq(notificationDevices.userId, device.userId), eq(notificationDevices.familyId, device.familyId), eq(notificationDevices.tokenHash, device.tokenHash), eq(notificationDevices.updatedAt, device.updatedAt)));
  }
}
export async function cleanupNotificationDevices(db: Database, now = new Date()) {
  return db.delete(notificationDevices).where(or(lte(notificationDevices.updatedAt, cutoff(now)), notExists(activeSession(db, now))));
}

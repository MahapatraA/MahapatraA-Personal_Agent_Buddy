import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import type { DatabaseExecutor } from '../db/client';
import { NewRefreshToken, RefreshToken, refreshTokens, notificationDevices } from '../db/schema';

export async function createRefreshToken(
  db: DatabaseExecutor,
  values: NewRefreshToken
): Promise<RefreshToken> {
  const [record] = await db.insert(refreshTokens).values(values).returning();
  return record;
}

export async function findRefreshTokenByHash(
  db: DatabaseExecutor,
  tokenHash: string
): Promise<RefreshToken | undefined> {
  const [record] = await db
    .select()
    .from(refreshTokens)
    .where(eq(refreshTokens.tokenHash, tokenHash))
    .limit(1);
  return record;
}

export async function revokeRefreshTokenIfActive(
  db: DatabaseExecutor,
  tokenHash: string,
  revokedAt: Date
): Promise<string | undefined> {
  const [record] = await db
    .update(refreshTokens)
    .set({ revokedAt, lastUsedAt: revokedAt })
    .where(and(eq(refreshTokens.tokenHash, tokenHash), isNull(refreshTokens.revokedAt)))
    .returning({ id: refreshTokens.id });

  return record?.id;
}

export async function lockRefreshFamily(db: DatabaseExecutor, familyId: string): Promise<void> {
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${familyId}::text, 0))`);
}

export async function revokeRefreshFamily(db: DatabaseExecutor, familyId: string, now: Date): Promise<void> {
  await db.update(refreshTokens).set({ revokedAt: now })
    .where(and(eq(refreshTokens.familyId, familyId), isNull(refreshTokens.revokedAt)));
  await db.delete(notificationDevices).where(eq(notificationDevices.familyId, familyId));
}

/** The family remains valid across rotation only while a live successor exists. */
export async function hasActiveRefreshFamily(db: DatabaseExecutor, userId: string, familyId: string, now: Date): Promise<boolean> {
  const [record] = await db.select({ id: refreshTokens.id }).from(refreshTokens)
    .where(and(eq(refreshTokens.userId, userId), eq(refreshTokens.familyId, familyId),
      isNull(refreshTokens.revokedAt), gt(refreshTokens.expiresAt, now))).limit(1);
  return record !== undefined;
}

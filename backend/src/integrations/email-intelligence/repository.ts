import { and, eq, gt, isNull, lte, or } from 'drizzle-orm';
import { getDatabase, type Database } from '../../db/client';
import { emailAnalysisRequests } from '../../db/schema';

export interface AnalysisPreviewRecord {
  id: string; userId: string; fingerprint: string; destination: string; model: string; expiresAt: Date;
}
export interface AnalysisPreviewStore {
  create(record: AnalysisPreviewRecord): Promise<void>;
  pending(userId: string, id: string, now: Date): Promise<AnalysisPreviewRecord | null>;
  consume(userId: string, id: string, fingerprint: string, now: Date): Promise<boolean>;
}
export class DatabaseAnalysisPreviewStore implements AnalysisPreviewStore {
  constructor(private readonly database: () => Database = getDatabase) {}
  async create(record: AnalysisPreviewRecord) {
    await this.database().insert(emailAnalysisRequests).values(record);
  }
  async pending(userId: string, id: string, now: Date) {
    const [record] = await this.database().select().from(emailAnalysisRequests).where(and(
      eq(emailAnalysisRequests.userId, userId), eq(emailAnalysisRequests.id, id), isNull(emailAnalysisRequests.consentedAt),
      gt(emailAnalysisRequests.expiresAt, now)));
    return record ?? null;
  }
  async consume(userId: string, id: string, fingerprint: string, now: Date) {
    const [record] = await this.database().update(emailAnalysisRequests).set({ consentedAt: now }).where(and(
      eq(emailAnalysisRequests.userId, userId), eq(emailAnalysisRequests.id, id), eq(emailAnalysisRequests.fingerprint, fingerprint),
      isNull(emailAnalysisRequests.consentedAt), gt(emailAnalysisRequests.expiresAt, now))).returning({ id: emailAnalysisRequests.id });
    return !!record;
  }
}
export async function cleanupEmailAnalysisRequests(db: Database, now = new Date()) {
  const cutoff = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  return db.delete(emailAnalysisRequests).where(or(
    and(isNull(emailAnalysisRequests.consentedAt), lte(emailAnalysisRequests.expiresAt, now)),
    lte(emailAnalysisRequests.consentedAt, cutoff)));
}

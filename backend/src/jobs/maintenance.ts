import { lte, eq, and, notExists, gt, isNull } from 'drizzle-orm';
import { getDatabase, type Database } from '../db/client';
import { agentToolContexts, revokedChatGrants, calendarActionClaims, refreshTokens, googleOAuthAttempts, calendarOAuthAttempts } from '../db/schema';
import { cleanupEmailAnalysisRequests } from '../integrations/email-intelligence/repository';
import { cleanupNotificationDevices } from '../integrations/notifications/repository';
import { BriefingRepository } from '../briefings/repository';
import { ApprovalRepository } from '../approvals/repository';
import { ApplicationRepository } from '../applications/repository';
import { DiscoveryRepository } from '../discovery/repository';
import { JobRepository } from './repository';

export async function runMaintenance(db: Database = getDatabase(), now = new Date()) {
  const removed = await db.delete(refreshTokens).where(lte(refreshTokens.expiresAt, now));
  await db.delete(revokedChatGrants).where(notExists(db.select({id:refreshTokens.id}).from(refreshTokens).where(and(eq(refreshTokens.userId,revokedChatGrants.userId),eq(refreshTokens.familyId,revokedChatGrants.sessionId),isNull(refreshTokens.revokedAt),gt(refreshTokens.expiresAt,now)))));
  await db.delete(calendarActionClaims).where(lte(calendarActionClaims.eventEnd,new Date(+now-30*86400000)));
  const attempts = await db.delete(googleOAuthAttempts).where(lte(googleOAuthAttempts.expiresAt, now));
  await db.delete(calendarOAuthAttempts).where(lte(calendarOAuthAttempts.expiresAt, now));
  await db.delete(agentToolContexts).where(lte(agentToolContexts.expiresAt, now));
  const analysis = await cleanupEmailAnalysisRequests(db, now);
  const devices = await cleanupNotificationDevices(db, now);
  await new JobRepository(() => db).prune(now);
  await new BriefingRepository(() => db).prune(now);
  await new ApplicationRepository(() => db).prune(now);
  await new DiscoveryRepository(() => db).prune(now);
  await new ApprovalRepository(() => db).prune(now);
  return { expiredRefreshTokens: removed.rowCount ?? 0, expiredGoogleAttempts: attempts.rowCount ?? 0, expiredAnalysisRecords: analysis.rowCount ?? 0, staleDevices: devices.rowCount ?? 0 };
}

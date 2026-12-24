import { lte } from 'drizzle-orm';
import { closeDatabase, getDatabase } from '../db/client';
import { cleanupNotificationDevices } from '../integrations/notifications/repository';
import { cleanupEmailAnalysisRequests } from '../integrations/email-intelligence/repository';
import { refreshTokens, googleOAuthAttempts } from '../db/schema';

async function main(): Promise<void> {
  try {
    const removed = await getDatabase().delete(refreshTokens)
      .where(lte(refreshTokens.expiresAt, new Date()));
    console.log('Expired refresh tokens removed:', removed.rowCount ?? 0);
    const attempts = await getDatabase().delete(googleOAuthAttempts).where(lte(googleOAuthAttempts.expiresAt, new Date()));
    console.log('Expired Google connection attempts removed:', attempts.rowCount ?? 0);
    const analysis = await cleanupEmailAnalysisRequests(getDatabase());
    console.log('Expired email analysis records removed:', analysis.rowCount ?? 0);
    const devices = await cleanupNotificationDevices(getDatabase());
    console.log('Stale notification devices removed:', devices.rowCount ?? 0);
  } finally {
    await closeDatabase();
  }
}
main().catch(() => { console.error('Refresh token cleanup failed.'); process.exitCode = 1; });

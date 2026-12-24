import { lte } from 'drizzle-orm';
import { closeDatabase, getDatabase } from '../db/client';
import { refreshTokens } from '../db/schema';

async function main(): Promise<void> {
  try {
    const removed = await getDatabase().delete(refreshTokens)
      .where(lte(refreshTokens.expiresAt, new Date()));
    console.log('Expired refresh tokens removed:', removed.rowCount ?? 0);
  } finally {
    await closeDatabase();
  }
}
main().catch(() => { console.error('Refresh token cleanup failed.'); process.exitCode = 1; });

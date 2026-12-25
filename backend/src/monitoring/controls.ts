import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type { Transaction } from '../db/client';
import { backgroundJobs, jobMonitoring, users } from '../db/schema';
import { HttpError } from '../errors/http-error';

export async function lockDiscoveryUser(tx: Transaction, userId: string) {
  // Consistent lock order for both manual and scheduled discovery writes.
  const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('no key update');
  if (!user) throw new HttpError(401, 'Authentication required.');
}
export async function cancelQueuedMonitoring(tx: Transaction, userId: string, now: Date) {
  await tx.update(backgroundJobs).set({ status: 'cancelled', finishedAt: now }).where(and(eq(backgroundJobs.userId, userId), eq(backgroundJobs.kind, 'job_monitor'), eq(backgroundJobs.status, 'queued')));
}
/** Requires the user lock. Disabling the row erases saved criteria and invalidates all previous revisions. */
export async function disableMonitoring(tx: Transaction, userId: string, now: Date) {
  await tx.update(jobMonitoring).set({ enabled: false, query: '', location: '', time: '08:00', timezone: 'UTC', push: false,
    sourceFingerprint: '', revision: randomUUID(), nextRunAt: null, lastRunId: null, lastRun: null }).where(eq(jobMonitoring.userId, userId));
  await cancelQueuedMonitoring(tx, userId, now);
}

import { randomUUID } from 'node:crypto';
import { and, eq, gt, lte } from 'drizzle-orm';
import { getDatabase, type Database, type Transaction } from '../db/client';
import { backgroundJobs, jobMonitoring, users } from '../db/schema';
import { localDate, nextRun } from '../briefings/schedule';
import { storePostingsInTransaction } from '../discovery/repository';
import type { Posting, Source, SourceResult } from '../discovery/source';
import type { BackgroundJob } from '../jobs/repository';
import { cancelMonitorProposals, cancelQueuedMonitoring, disableMonitoring, lockDiscoveryUser } from './controls';
import type { MonitorInput, MonitorSummary } from './types';

const defaults = { enabled: false, query: '', location: '', time: '08:00', timezone: 'UTC', push: false, sourceFingerprint: '', nextRunAt: null, lastRun: null };
const scheduleKey = (userId: string, day: string, revision: string) => 'job-monitor-' + userId + '-' + day + '-' + revision;
type Row = typeof jobMonitoring.$inferSelect;
function settings(row?: Row) {
  if (!row) return defaults;
  const { enabled, query, location, time, timezone, push, sourceFingerprint, nextRunAt, lastRun } = row;
  return { enabled, query, location, time, timezone, push, sourceFingerprint, nextRunAt, lastRun };
}
function matchesRun(row: Row, job: BackgroundJob) {
  return row.enabled && job.kind === 'job_monitor' && row.userId === job.userId &&
    job.scheduleKey === scheduleKey(row.userId, localDate(row.timezone, job.scheduledAt), row.revision);
}
async function liveClaim(tx: Transaction, job: BackgroundJob, now: Date) {
  const [claim] = await tx.select({ id: backgroundJobs.id }).from(backgroundJobs).where(and(eq(backgroundJobs.id, job.id),
    eq(backgroundJobs.userId, job.userId!), eq(backgroundJobs.kind, 'job_monitor'), eq(backgroundJobs.status, 'running'),
    eq(backgroundJobs.attempts, job.attempts), gt(backgroundJobs.leaseExpiresAt, now))).for('update');
  return !!claim;
}
// Requires owner lock, including when invoked from the approval transaction.
export async function configureMonitoringInTransaction(tx: Transaction, userId: string, input: MonitorInput, now: Date, approvalId?: string) {
  const [existing] = await tx.select().from(jobMonitoring).where(eq(jobMonitoring.userId, userId));
  await cancelMonitorProposals(tx, userId, now, approvalId);
  if (existing?.enabled && existing.query === input.query && existing.location === input.location &&
      existing.time === input.time && existing.timezone === input.timezone && existing.push === input.push &&
      existing.sourceFingerprint === input.sourceFingerprint) return existing;
  const values = { ...input, enabled: true, revision: randomUUID(), nextRunAt: nextRun(input.time, input.timezone, now), lastRunId: null, lastRun: null };
  const [row] = await tx.insert(jobMonitoring).values({ userId, ...values }).onConflictDoUpdate({ target: jobMonitoring.userId, set: values }).returning();
  await cancelQueuedMonitoring(tx, userId, now);
  return row;
}
export class MonitoringRepository {
  constructor(private database: () => Database = getDatabase) {}
  async settings(userId: string) {
    const [row] = await this.database().select().from(jobMonitoring).where(eq(jobMonitoring.userId, userId));
    return settings(row);
  }
  async configure(userId: string, input: MonitorInput, now = new Date()) {
    return this.database().transaction(async tx => {
      await lockDiscoveryUser(tx, userId);
      return settings(await configureMonitoringInTransaction(tx, userId, input, now));
    });
  }
  async disable(userId: string, now = new Date()) {
    await this.database().transaction(async tx => { await lockDiscoveryUser(tx, userId); await disableMonitoring(tx, userId, now); });
  }
  async schedule(now: Date) {
    // Select candidates without locks; acquire user before preference/job locks to avoid lock inversion
    // with configure/clear/owner deletion. Recheck due state after locking.
    const due = await this.database().select({ userId: jobMonitoring.userId }).from(jobMonitoring)
      .where(and(eq(jobMonitoring.enabled, true), lte(jobMonitoring.nextRunAt, now))).orderBy(jobMonitoring.nextRunAt).limit(50);
    for (const candidate of due) await this.database().transaction(async tx => {
      const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, candidate.userId)).for('no key update', { skipLocked: true });
      if (!user) return;
      const [row] = await tx.select().from(jobMonitoring).where(and(eq(jobMonitoring.userId, user.id), eq(jobMonitoring.enabled, true), lte(jobMonitoring.nextRunAt, now))).for('update');
      if (!row?.nextRunAt) return;
      const scheduled = row.nextRunAt, day = localDate(row.timezone, scheduled);
      if (day === localDate(row.timezone, now) && now.getTime() - scheduled.getTime() < 6 * 3600000) {
        // Unique key and schedule advancement occur in the same transaction.
        await tx.insert(backgroundJobs).values({ userId: user.id, kind: 'job_monitor', scheduleKey: scheduleKey(user.id, day, row.revision),
          scheduledAt: scheduled, nextAttemptAt: scheduled, maxAttempts: 1 }).onConflictDoNothing();
      }
      await tx.update(jobMonitoring).set({ nextRunAt: nextRun(row.time, row.timezone, now) }).where(eq(jobMonitoring.userId, user.id));
    });
  }
  async active(job: BackgroundJob, now: Date) {
    if (!job.userId || !job.leaseExpiresAt || job.leaseExpiresAt <= now || job.status !== 'running') return null;
    const [row] = await this.database().select().from(jobMonitoring).where(eq(jobMonitoring.userId, job.userId));
    if (!row || !matchesRun(row, job) || row.lastRunId === job.id || localDate(row.timezone, now) !== localDate(row.timezone, job.scheduledAt)) return null;
    return { revision: row.revision, query: row.query, location: row.location, push: row.push, sourceFingerprint: row.sourceFingerprint };
  }
  async store(job: BackgroundJob, revision: string, postings: Posting[], sources: (Source & { status: SourceResult['status'] })[], now: Date) {
    if (!job.userId) return null;
    const userId = job.userId;
    return this.database().transaction(async tx => {
      await lockDiscoveryUser(tx, userId);
      const [row] = await tx.select().from(jobMonitoring).where(eq(jobMonitoring.userId, userId)).for('update');
      if (!row || row.revision !== revision || !matchesRun(row, job) || row.lastRunId === job.id ||
        localDate(row.timezone, now) !== localDate(row.timezone, job.scheduledAt) || !await liveClaim(tx, job, now)) return null;
      // Process previously seen matches even beyond the first 50; then admit up to 50 unseen postings.
      // Manual and monitoring paths share the same owner lock and composite deduplication.
      const { inserted, storageFull, truncated } = await storePostingsInTransaction(tx, userId, postings, now, 50);
      const summary: MonitorSummary = { scheduledAt: job.scheduledAt.toISOString(), completedAt: now.toISOString(), sources, newCount: inserted, truncated, storageFull,
        notification: row.push ? inserted > 0 ? 'unconfirmed' : 'no_new_jobs' : 'not_requested' };
      await tx.update(jobMonitoring).set({ lastRunId: job.id, lastRun: summary }).where(eq(jobMonitoring.userId, userId));
      return summary;
    });
  }
  async canNotify(job: BackgroundJob, revision: string, now: Date) {
    if (!job.userId) return false;
    const [row] = await this.database().select().from(jobMonitoring).where(eq(jobMonitoring.userId, job.userId));
    if (!row || row.revision !== revision || !matchesRun(row, job) || row.lastRunId !== job.id || row.lastRun?.notification !== 'unconfirmed') return false;
    const [claim] = await this.database().select({ id: backgroundJobs.id }).from(backgroundJobs).where(and(eq(backgroundJobs.id, job.id), eq(backgroundJobs.userId, job.userId), eq(backgroundJobs.kind, 'job_monitor'), eq(backgroundJobs.status, 'running'), eq(backgroundJobs.attempts, job.attempts), gt(backgroundJobs.leaseExpiresAt, now)));
    return !!claim;
  }
  async confirmNotification(job: BackgroundJob, revision: string, now: Date) {
    if (!job.userId) return false;
    const userId = job.userId;
    return this.database().transaction(async tx => {
      await lockDiscoveryUser(tx, userId);
      const [row] = await tx.select().from(jobMonitoring).where(eq(jobMonitoring.userId, userId)).for('update');
      if (!row || row.revision !== revision || !matchesRun(row, job) || row.lastRunId !== job.id || row.lastRun?.notification !== 'unconfirmed' || !await liveClaim(tx, job, now)) return false;
      await tx.update(jobMonitoring).set({ lastRun: { ...row.lastRun, notification: 'accepted' } }).where(eq(jobMonitoring.userId, userId));
      return true;
    });
  }
}

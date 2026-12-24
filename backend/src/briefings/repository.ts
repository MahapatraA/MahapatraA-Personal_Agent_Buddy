import { randomUUID } from 'node:crypto';
import { and, desc, eq, gt, lte } from 'drizzle-orm';
import { getDatabase, type Database } from '../db/client';
import { backgroundJobs, briefingPreferences, dailyBriefings, googleConnections, users, type BriefingEmail } from '../db/schema';
import type { BackgroundJob } from '../jobs/repository';
import { HttpError } from '../errors/http-error';
import { localDate, nextRun } from './schedule';

type Settings = { enabled: boolean; time: string; timezone: string; push: boolean };
const defaults: Settings = { enabled: false, time: '08:00', timezone: 'UTC', push: false };
const publicSettings = (row?: typeof briefingPreferences.$inferSelect) => row ?
  { enabled: row.enabled, time: row.time, timezone: row.timezone, push: row.push, nextRunAt: row.nextRunAt } : { ...defaults, nextRunAt: null };
export class BriefingRepository {
  constructor(private readonly database: () => Database = getDatabase) {}
  async settings(userId: string) {
    const [row] = await this.database().select().from(briefingPreferences).where(eq(briefingPreferences.userId, userId));
    return publicSettings(row);
  }
  async configure(userId: string, input: Settings, now = new Date()) {
    return this.database().transaction(async tx => {
      const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
      if (!user) throw new HttpError(401, 'Authentication required.');
      if (input.enabled) {
        const [connection] = await tx.select({ id: googleConnections.userId }).from(googleConnections).where(eq(googleConnections.userId, userId));
        if (!connection) throw new HttpError(409, 'Connect Google first.');
      }
      const values = { ...input, revision: randomUUID(), nextRunAt: input.enabled ? nextRun(input.time, input.timezone, now) : null };
      const [row] = await tx.insert(briefingPreferences).values({ userId, ...values }).onConflictDoUpdate({ target: briefingPreferences.userId, set: values }).returning();
      await tx.update(backgroundJobs).set({ status: 'cancelled', finishedAt: now }).where(and(eq(backgroundJobs.userId, userId), eq(backgroundJobs.kind, 'briefing'), eq(backgroundJobs.status, 'queued')));
      return publicSettings(row);
    });
  }
  async schedule(now: Date) {
    await this.database().transaction(async tx => {
      const rows = await tx.select().from(briefingPreferences).where(and(eq(briefingPreferences.enabled, true), lte(briefingPreferences.nextRunAt, now)))
        .orderBy(briefingPreferences.nextRunAt).limit(50).for('update', { skipLocked: true });
      for (const row of rows) {
        const scheduled = row.nextRunAt!;
        const day = localDate(row.timezone, scheduled);
        // No bulk catch-up; stale days are skipped and the next future local occurrence is scheduled.
        if (day === localDate(row.timezone, now) && now.getTime() - scheduled.getTime() < 6 * 3600000) {
          const [existing] = await tx.select({ day: dailyBriefings.localDate }).from(dailyBriefings).where(and(eq(dailyBriefings.userId, row.userId), eq(dailyBriefings.localDate, day)));
          if (!existing) await tx.insert(backgroundJobs).values({ userId: row.userId, kind: 'briefing', scheduleKey: 'briefing-' + row.userId + '-' + day + '-' + row.revision,
            scheduledAt: scheduled, nextAttemptAt: scheduled, maxAttempts: 1 }).onConflictDoNothing();
        }
        await tx.update(briefingPreferences).set({ nextRunAt: nextRun(row.time, row.timezone, now) }).where(eq(briefingPreferences.userId, row.userId));
      }
    });
  }
  async active(job: BackgroundJob) {
    if (!job.userId || !job.scheduleKey) return null;
    const [row] = await this.database().select().from(briefingPreferences).where(and(eq(briefingPreferences.userId, job.userId), eq(briefingPreferences.enabled, true)));
    if (!row) return null;
    const day = localDate(row.timezone, job.scheduledAt);
    if (job.scheduleKey !== 'briefing-' + row.userId + '-' + day + '-' + row.revision) return null;
    return { day, revision: row.revision, push: row.push };
  }
  async store(job: BackgroundJob, setting: { day: string; revision: string }, data: { sourceStatus: 'available' | 'unavailable'; emails: BriefingEmail[]; truncated: boolean }, now: Date) {
    return this.database().transaction(async tx => {
      if (!job.userId) return false;
      const [pref] = await tx.select().from(briefingPreferences).where(and(eq(briefingPreferences.userId, job.userId), eq(briefingPreferences.enabled, true), eq(briefingPreferences.revision, setting.revision))).for('update');
      if (!pref) return false;
      // Fence writes after lease recovery; no result from a stale worker.
      const [claim] = await tx.select().from(backgroundJobs).where(and(eq(backgroundJobs.id, job.id), eq(backgroundJobs.status, 'running'), eq(backgroundJobs.attempts, job.attempts), gt(backgroundJobs.leaseExpiresAt, now))).for('update');
      if (!claim) return false;
      const [result] = await tx.insert(dailyBriefings).values({ userId: job.userId, localDate: setting.day, generatedAt: now, ...data }).onConflictDoNothing().returning({ day: dailyBriefings.localDate });
      return !!result;
    });
  }
  async list(userId: string) {
    return this.database().select({ localDate: dailyBriefings.localDate, generatedAt: dailyBriefings.generatedAt, sourceStatus: dailyBriefings.sourceStatus, emails: dailyBriefings.emails, truncated: dailyBriefings.truncated })
      .from(dailyBriefings).where(eq(dailyBriefings.userId, userId)).orderBy(desc(dailyBriefings.localDate)).limit(30);
  }
  async clear(userId: string) {
    // Disable and invalidate pending work atomically before erasing snapshots.
    await this.database().transaction(async tx => {
      await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
      await tx.update(briefingPreferences).set({ enabled: false, revision: randomUUID(), nextRunAt: null }).where(eq(briefingPreferences.userId, userId));
      await tx.update(backgroundJobs).set({ status: 'cancelled', finishedAt: new Date() }).where(and(eq(backgroundJobs.userId, userId), eq(backgroundJobs.kind, 'briefing'), eq(backgroundJobs.status, 'queued')));
      await tx.delete(dailyBriefings).where(eq(dailyBriefings.userId, userId));
    });
  }
  async prune(now: Date) { await this.database().delete(dailyBriefings).where(lte(dailyBriefings.generatedAt, new Date(now.getTime() - 30 * 86400000))); }
}

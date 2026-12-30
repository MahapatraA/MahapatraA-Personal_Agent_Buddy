import { and, count, desc, eq, inArray, lte, sql } from 'drizzle-orm';
import { getDatabase, type Database, type Transaction } from '../db/client';
import { backgroundJobs, users, notificationDeliveries } from '../db/schema';
import { MonitoringRepository } from '../monitoring/repository';
import { BriefingRepository } from '../briefings/repository';
import { HttpError } from '../errors/http-error';

export type BackgroundJob = typeof backgroundJobs.$inferSelect;
export type DispatchJob = { id: string; attempt: number };
const terminal = ['completed', 'failed', 'cancelled'] as const;
const retryAt = (now: Date, attempt: number) => new Date(now.getTime() + 30000 * 2 ** (attempt - 1));
export function publicJob(job: BackgroundJob) {
  const { id, requestId, kind, status, scheduledAt, nextAttemptAt, attempts, errorCode, createdAt, finishedAt } = job;
  return { id, requestId, kind, status, scheduledAt, nextAttemptAt, attempts, errorCode, createdAt, finishedAt };
}
export class JobRepository {
  constructor(private readonly database: () => Database = getDatabase) {}
  async createReminder(userId: string, requestId: string, scheduledAt: Date, now = new Date()) {
    return this.database().transaction(tx => createReminderInTransaction(tx, userId, requestId, scheduledAt, now));
  }
  async list(userId: string) {
    return (await this.database().select().from(backgroundJobs).where(eq(backgroundJobs.userId, userId)).orderBy(desc(backgroundJobs.createdAt), desc(backgroundJobs.id)).limit(50)).map(publicJob);
  }
  async get(userId: string, id: string) {
    const [r] = await this.database().select().from(backgroundJobs).where(and(eq(backgroundJobs.id, id), eq(backgroundJobs.userId, userId)));
    if (!r) throw new HttpError(404, 'Job not found.');
    return publicJob(r);
  }
  async cancel(userId: string, id: string, now = new Date()) {
    const [r] = await this.database().update(backgroundJobs).set({ status: 'cancelled', finishedAt: now }).where(and(eq(backgroundJobs.id, id), eq(backgroundJobs.userId, userId), eq(backgroundJobs.status, 'queued'))).returning();
    if (r) return publicJob(r);
    const current = await this.get(userId, id);
    if (current.status === 'cancelled') return current;
    throw new HttpError(409, 'Only queued jobs can be cancelled.');
  }
  async scheduleMonitoring(now: Date) { await new MonitoringRepository(this.database).schedule(now); }
  async scheduleBriefings(now: Date) { await new BriefingRepository(this.database).schedule(now); }
  async scheduleMaintenance(now: Date) {
    const day = now.toISOString().slice(0, 10);
    await this.database().insert(backgroundJobs).values({ kind: 'maintenance', scheduleKey: 'maintenance-' + day, scheduledAt: now, nextAttemptAt: now, maxAttempts: 3 }).onConflictDoNothing();
  }
  async due(now: Date): Promise<DispatchJob[]> {
    const rows = await this.database().select({ id: backgroundJobs.id, attempts: backgroundJobs.attempts }).from(backgroundJobs)
      .where(and(eq(backgroundJobs.status, 'queued'), lte(backgroundJobs.nextAttemptAt, now))).orderBy(backgroundJobs.nextAttemptAt, backgroundJobs.id).limit(100);
    return rows.map(r => ({ id: r.id, attempt: r.attempts + 1 }));
  }
  async claim(input: DispatchJob, now: Date): Promise<BackgroundJob | null> {
    const [r] = await this.database().update(backgroundJobs).set({ status: 'running', attempts: input.attempt, leaseExpiresAt: new Date(now.getTime() + 120000), errorCode: null })
      .where(and(eq(backgroundJobs.id, input.id), eq(backgroundJobs.status, 'queued'), eq(backgroundJobs.attempts, input.attempt - 1), lte(backgroundJobs.nextAttemptAt, now), sql`${backgroundJobs.attempts} < ${backgroundJobs.maxAttempts}`)).returning();
    return r ?? null;
  }
  async finish(job: BackgroundJob, outcome: 'completed' | 'failed' | 'delivery_unconfirmed', now: Date) {
    if (job.kind === 'notification_retry' && outcome !== 'completed') {
      const key = /^notification-retry:([0-9a-f-]{36}):([23])$/.exec(job.scheduleKey ?? '');
      if (key && job.userId === null) {
        // Requeue only if the exact ledger attempt was never claimed. Pending
        // means the outcome may be ambiguous, even after a worker crash.
        await this.database().transaction(async tx => {
          const [live] = await tx.select().from(backgroundJobs).where(and(eq(backgroundJobs.id,job.id),
            eq(backgroundJobs.status,'running'),eq(backgroundJobs.attempts,job.attempts))).for('update');
          if (!live) return;
          const [delivery] = await tx.select().from(notificationDeliveries).where(eq(notificationDeliveries.id,key[1]!)).for('update');
          const unclaimed = delivery && delivery.retryAt && delivery.attempts + 1 === Number(key[2]) &&
            (delivery.status === 'quota' || delivery.status === 'unavailable');
          const due = new Date(Math.max(retryAt(now,job.attempts).getTime(),delivery?.retryAt?.getTime() ?? 0));
          const safe = unclaimed && !delivery.receivedAt && delivery.expiresAt && due < delivery.expiresAt && job.attempts < job.maxAttempts;
          await tx.update(backgroundJobs).set({ status:safe?'queued':'failed', leaseExpiresAt:null,
            ...(safe ? {nextAttemptAt:due,finishedAt:null} : {finishedAt:now}),errorCode:outcome }).where(eq(backgroundJobs.id,job.id));
          if (unclaimed && !safe) await tx.update(notificationDeliveries).set({retryAt:null}).where(eq(notificationDeliveries.id,delivery.id));
        });
        return;
      }
    }
    const retry = outcome === 'failed'  && job.kind === 'maintenance' && job.attempts < job.maxAttempts;
    const state = retry ? 'queued' : outcome === 'completed' ? 'completed' : 'failed';
    await this.database().update(backgroundJobs).set({ status: state, leaseExpiresAt: null,
      ...(retry ? { nextAttemptAt: retryAt(now, job.attempts), finishedAt: null } : { finishedAt: now }),
      errorCode: outcome === 'completed' ? null : outcome })
      .where(and(eq(backgroundJobs.id, job.id), eq(backgroundJobs.status, 'running'), eq(backgroundJobs.attempts, job.attempts)));
  }
  async recover(now: Date) {
    const rows = await this.database().select().from(backgroundJobs).where(and(eq(backgroundJobs.status, 'running'), lte(backgroundJobs.leaseExpiresAt, now))).limit(100);
    for (const row of rows) await this.finish(row, row.kind !== 'maintenance' ? 'delivery_unconfirmed' : 'failed', now);
  }
  async prune(now: Date) {
    await this.database().delete(backgroundJobs).where(and(inArray(backgroundJobs.status, [...terminal]), lte(backgroundJobs.finishedAt, new Date(now.getTime() - 30 * 86400000))));
  }
}

export async function createReminderInTransaction(tx: Transaction, userId: string, requestId: string, scheduledAt: Date, now: Date) {
  const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
  if (!user) throw new HttpError(401, 'Authentication required.');
  const [old] = await tx.select().from(backgroundJobs).where(and(eq(backgroundJobs.userId, userId), eq(backgroundJobs.requestId, requestId)));
  if (old) {
    if (old.scheduledAt.getTime() !== scheduledAt.getTime()) throw new HttpError(409, 'Request ID was used for another schedule.');
    return publicJob(old);
  }
  if (scheduledAt.getTime() < now.getTime() + 5000 || scheduledAt.getTime() > now.getTime() + 30 * 86400000) throw new HttpError(400, 'Schedule 5 seconds to 30 days in the future.');
  const [active] = await tx.select({ n: count() }).from(backgroundJobs).where(and(eq(backgroundJobs.userId, userId), eq(backgroundJobs.kind, 'reminder'), inArray(backgroundJobs.status, ['queued', 'running'])));
  if (active.n >= 20) throw new HttpError(409, 'Too many pending reminders.');
  const [row] = await tx.insert(backgroundJobs).values({ userId, requestId, kind: 'reminder', scheduledAt, nextAttemptAt: scheduledAt, maxAttempts: 1 }).returning();
  return publicJob(row);
}

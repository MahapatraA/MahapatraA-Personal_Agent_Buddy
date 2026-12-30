import { randomUUID } from 'node:crypto';
import { afterAll, describe, it, expect, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { closeDatabase, getDatabase } from '../../src/db/client';
import { backgroundJobs, users } from '../../src/db/schema';
import { createJobsRuntime, QUEUE_NAME } from '../../src/jobs/runtime';
import { JobProcessor } from '../../src/jobs/processor';
import { MonitoringRepository } from '../../src/monitoring/repository';
import { MonitoringService } from '../../src/monitoring/service';
import { JobSourceClient, type Source } from '../../src/discovery/source';
import { sourceFingerprint } from '../../src/monitoring/types';
import { JobRepository } from '../../src/jobs/repository';

const redisUrl = process.env.TEST_REDIS_URL;
describe.skipIf(!redisUrl)('real Redis/BullMQ background dispatch', () => {
  afterAll(closeDatabase);
  it('dispatches durable reminders and job monitors through a separate worker and records completion', async () => {
    const prefix = 'buddytest-' + randomUUID();
    const userId = randomUUID(), now = new Date();
    const db = getDatabase();
    await db.insert(users).values({ id: userId, email: userId + '@example.org', passwordHash: 'test' });
    const [row] = await db.insert(backgroundJobs).values({ userId, kind: 'reminder', scheduledAt: now, nextAttemptAt: now, maxAttempts: 1 }).returning();
    const repository = new JobRepository();
    const notify = vi.fn().mockResolvedValue({ attempted: 1, accepted: 1 });
    const monitorRepo = new MonitoringRepository(), client = new JobSourceClient();
    const source: Source = { provider: 'greenhouse', board: 'example', company: 'Example' };
    vi.spyOn(client, 'list').mockResolvedValue({ source, status: 'available', items: [{ ...source, key: 'greenhouse:example:1', title: 'Engineer', location: 'Remote',
      url: 'https://job-boards.greenhouse.io/example/jobs/1', observedAt: now }] });
    const monitorNotify = { sendUpdate: vi.fn().mockResolvedValue({ attempted: 1, accepted: 1 }) };
    await monitorRepo.configure(userId, { query: 'Engineer', location: '', time: now.toISOString().slice(11, 16), timezone: 'UTC',
      push: true, sourceFingerprint: sourceFingerprint([source]) }, new Date(now.getTime() - 120000));
    const monitor = new MonitoringService(monitorRepo, client, monitorNotify, () => [source]);
    const processor = new JobProcessor(repository, async () => undefined, notify, undefined, undefined, monitor);
    const runtime = createJobsRuntime({ redisUrl: redisUrl!, prefix }, repository, processor);
    try {
      await vi.waitFor(async () => { expect((await repository.get(userId, row.id)).status).toBe('completed'); }, { timeout: 15000, interval: 200 });
      await vi.waitFor(async () => {
        expect((await monitorRepo.settings(userId)).lastRun).toMatchObject({ newCount: 1, notification: 'accepted' });
        expect((await repository.list(userId)).find(job => job.kind === 'job_monitor')?.status).toBe('completed');
      }, { timeout: 15000, interval: 200 });
      expect(monitorNotify.sendUpdate).toHaveBeenCalledExactlyOnceWith(userId);
      expect(notify).toHaveBeenCalledWith(userId, new Date(now.getTime() + 86400000), row.id);
      expect(notify).toHaveBeenCalledTimes(1);
    } finally {
      await runtime.close();
      const connection = new IORedis(redisUrl!, { maxRetriesPerRequest: 1 });
      const queue = new Queue(QUEUE_NAME, { prefix, connection });
      try { await queue.obliterate({ force: true }); } finally { await queue.close(); connection.disconnect(); }
      await db.delete(users).where(eq(users.id, userId));
      await db.delete(backgroundJobs).where(eq(backgroundJobs.scheduleKey, 'maintenance-' + now.toISOString().slice(0, 10)));
    }
  }, 30000);
});

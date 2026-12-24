import { randomUUID } from 'node:crypto';
import { afterAll, describe, it, expect, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { closeDatabase, getDatabase } from '../../src/db/client';
import { backgroundJobs, users } from '../../src/db/schema';
import { createJobsRuntime, QUEUE_NAME } from '../../src/jobs/runtime';
import { JobProcessor } from '../../src/jobs/processor';
import { JobRepository } from '../../src/jobs/repository';

const redisUrl = process.env.TEST_REDIS_URL;
describe.skipIf(!redisUrl)('real Redis/BullMQ background dispatch', () => {
  afterAll(closeDatabase);
  it('dispatches a durable due reminder through a separate worker and records completion', async () => {
    const prefix = 'buddytest-' + randomUUID();
    const userId = randomUUID(), now = new Date();
    const db = getDatabase();
    await db.insert(users).values({ id: userId, email: userId + '@example.org', passwordHash: 'test' });
    const [row] = await db.insert(backgroundJobs).values({ userId, kind: 'reminder', scheduledAt: now, nextAttemptAt: now, maxAttempts: 1 }).returning();
    const repository = new JobRepository();
    const notify = vi.fn().mockResolvedValue({ attempted: 1, accepted: 1 });
    const processor = new JobProcessor(repository, async () => undefined, notify);
    const runtime = createJobsRuntime({ redisUrl: redisUrl!, prefix }, repository, processor);
    try {
      await vi.waitFor(async () => { expect((await repository.get(userId, row.id)).status).toBe('completed'); }, { timeout: 15000, interval: 200 });
      expect(notify).toHaveBeenCalledWith(userId);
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

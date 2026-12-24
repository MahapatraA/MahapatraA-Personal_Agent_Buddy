import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, describe, it, expect } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { closeDatabase, getDatabase } from '../../src/db/client';
import { backgroundJobs, users } from '../../src/db/schema';
import { JobRepository } from '../../src/jobs/repository';

const repo = new JobRepository();
const ids: string[] = [];
const jobIds: string[] = [];
const now = new Date('2031-01-02T00:00:00Z');
async function account() {
  const id = randomUUID(); ids.push(id);
  await getDatabase().insert(users).values({ id, email: id + '@example.org', passwordHash: 'test' });
  return id;
}
describe('durable background job state', () => {
  afterEach(async () => {
    if (jobIds.length) await getDatabase().delete(backgroundJobs).where(inArray(backgroundJobs.id, jobIds.splice(0)));
    if (ids.length) await getDatabase().delete(users).where(inArray(users.id, ids.splice(0)));
    await getDatabase().delete(backgroundJobs).where(eq(backgroundJobs.scheduleKey, 'maintenance-2031-01-02'));
  });
  afterAll(closeDatabase);
  it('isolates jobs, provides idempotent creation, rejects conflicting requests and cancels queued reminders', async () => {
    const user = await account(), other = await account(), requestId = randomUUID();
    const runAt = new Date(now.getTime() + 10000);
    const job = await repo.createReminder(user, requestId, runAt, now);
    expect((await repo.createReminder(user, requestId, runAt, now)).id).toBe(job.id);
    await expect(repo.createReminder(user, requestId, new Date(runAt.getTime() + 1000), now)).rejects.toThrow('another schedule');
    await expect(repo.get(other, job.id)).rejects.toThrow('not found');
    expect(await repo.list(other)).toEqual([]);
    await expect(repo.cancel(other, job.id)).rejects.toThrow();
    expect((await repo.cancel(user, job.id, now)).status).toBe('cancelled');
    expect(await repo.claim({ id: job.id, attempt: 1 }, runAt)).toBeNull();
  });
  it('claims exactly once, does not run before due time, and fails expired reminder lease without repeating', async () => {
    const user = await account(), runAt = new Date(now.getTime() + 10000);
    const job = await repo.createReminder(user, randomUUID(), runAt, now);
    expect(await repo.claim({ id: job.id, attempt: 1 }, now)).toBeNull();
    const claims = await Promise.all([repo.claim({ id: job.id, attempt: 1 }, runAt), repo.claim({ id: job.id, attempt: 1 }, runAt)]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    await expect(repo.cancel(user, job.id)).rejects.toThrow();
    await repo.recover(new Date(runAt.getTime() + 120001));
    expect(await repo.get(user, job.id)).toMatchObject({ status: 'failed', errorCode: 'delivery_unconfirmed', attempts: 1 });
    expect(await repo.claim({ id: job.id, attempt: 2 }, new Date(runAt.getTime() + 130000))).toBeNull();
  });
  it('schedules one maintenance job per UTC day and retries safely with backoff and a three-attempt cap', async () => {
    await Promise.all([repo.scheduleMaintenance(now), repo.scheduleMaintenance(now)]);
    const rows = await getDatabase().select().from(backgroundJobs).where(eq(backgroundJobs.scheduleKey, 'maintenance-2031-01-02'));
    expect(rows).toHaveLength(1);
    const job = rows[0]; jobIds.push(job.id);
    const first = (await repo.claim({ id: job.id, attempt: 1 }, now))!;
    await repo.finish(first, 'failed', now);
    expect(await repo.claim({ id: job.id, attempt: 2 }, now)).toBeNull();
    const secondTime = new Date(now.getTime() + 30000);
    const second = (await repo.claim({ id: job.id, attempt: 2 }, secondTime))!;
    expect(second.attempts).toBe(2);
    await repo.finish(second, 'failed', secondTime);
    const thirdTime = new Date(secondTime.getTime() + 60000);
    const third = (await repo.claim({ id: job.id, attempt: 3 }, thirdTime))!;
    await repo.finish(third, 'failed', thirdTime);
    const [final] = await getDatabase().select().from(backgroundJobs).where(eq(backgroundJobs.id, job.id));
    expect(final).toMatchObject({ status: 'failed', attempts: 3 });
    expect(await repo.claim({ id: job.id, attempt: 4 }, thirdTime)).toBeNull();
  });
});

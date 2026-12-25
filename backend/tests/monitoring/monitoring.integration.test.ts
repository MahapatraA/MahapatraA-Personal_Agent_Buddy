import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { closeDatabase, getDatabase } from '../../src/db/client';
import { backgroundJobs, discoveredJobs, jobMonitoring, users } from '../../src/db/schema';
import { MonitoringRepository } from '../../src/monitoring/repository';
import { MonitoringService } from '../../src/monitoring/service';
import { JobRepository } from '../../src/jobs/repository';
import { DiscoveryRepository, MAX_SAVED_JOBS } from '../../src/discovery/repository';
import { JobSourceClient, type Source, type Posting } from '../../src/discovery/source';
import { sourceFingerprint } from '../../src/monitoring/types';

const ids: string[] = [], repo = new MonitoringRepository(), jobs = new JobRepository(), discovery = new DiscoveryRepository();
const before = new Date('2031-01-02T07:59:00Z'), due = new Date('2031-01-02T08:00:00Z'), tomorrow = new Date('2031-01-03T08:00:00Z');
const source: Source = { provider: 'greenhouse', board: 'example', company: 'Example' };
const input = { query: 'Engineer', location: 'Remote', time: '08:00', timezone: 'UTC', push: true, sourceFingerprint: sourceFingerprint([source]) };
const statuses = [{ ...source, status: 'available' as const }];
const posting = (i = 1, observedAt = due): Posting => ({ ...source, key: 'greenhouse:example:' + i, title: 'Engineer', location: 'Remote', url: 'https://job-boards.greenhouse.io/example/jobs/' + i, observedAt });
async function account() { const id = randomUUID(); ids.push(id); await getDatabase().insert(users).values({ id, email: id + '@example.org', passwordHash: 'test' }); return id; }
async function scheduled(userId: string) {
  return getDatabase().select().from(backgroundJobs).where(and(eq(backgroundJobs.userId, userId), eq(backgroundJobs.kind, 'job_monitor')));
}
async function claim(userId: string, at = due) {
  const row = (await scheduled(userId)).find(row => row.status === 'queued')!;
  return (await jobs.claim({ id: row.id, attempt: 1 }, at))!;
}
describe('persistent scheduled job monitoring', () => {
  afterEach(async () => { if (ids.length) await getDatabase().delete(users).where(inArray(users.id, ids.splice(0))); });
  afterAll(closeDatabase);
  it('defaults off, schedules once under concurrent dispatchers and keeps an identical settings retry idempotent', async () => {
    const user = await account(), other = await account();
    expect((await repo.settings(user)).enabled).toBe(false);
    expect((await repo.configure(user, input, before)).nextRunAt).toEqual(due);
    await Promise.all([repo.schedule(due), repo.schedule(due)]);
    expect(await scheduled(user)).toHaveLength(1); expect(await scheduled(other)).toEqual([]);
    expect((await repo.settings(user)).nextRunAt).toEqual(tomorrow);
    await repo.configure(user, input, due);
    expect((await scheduled(user))[0].status).toBe('queued');
    const job = await claim(user), current = (await repo.active(job, due))!;
    const result = await repo.store(job, current.revision, [posting()], statuses, due);
    expect(result).toMatchObject({ newCount: 1, notification: 'unconfirmed' });
    expect(await repo.store(job, current.revision, [posting()], statuses, due)).toBeNull();
    expect(await repo.canNotify(job, current.revision, due)).toBe(true);
    expect(await repo.confirmNotification(job, current.revision, due)).toBe(true);
    expect((await repo.settings(user)).lastRun?.notification).toBe('accepted');
    expect((await discovery.list(other, 0, due)).items).toEqual([]);
  });
  it('shares deduplication with manual discovery and prioritizes unseen matches past the first 50', async () => {
    const user = await account();
    const manual = await discovery.begin(user, before);
    await discovery.store(user, manual, Array.from({ length: 50 }, (_, i) => posting(i + 1, before)), before);
    await repo.configure(user, input, before); await repo.schedule(due); const job = await claim(user);
    const current = (await repo.active(job, due))!;
    const matches = Array.from({ length: 110 }, (_, i) => posting(i + 1));
    const run = await repo.store(job, current.revision, matches, statuses, due);
    expect(run).toMatchObject({ newCount: 50, truncated: true });
    expect(await getDatabase().select().from(discoveredJobs).where(eq(discoveredJobs.userId, user))).toHaveLength(100);
    await jobs.finish(job, 'completed', due); await repo.schedule(tomorrow); const next = await claim(user, tomorrow);
    const settings = (await repo.active(next, tomorrow))!;
    expect(await repo.store(next, settings.revision, matches.map(p => ({ ...p, observedAt: tomorrow })), statuses, tomorrow)).toMatchObject({ newCount: 10, truncated: false });
    expect(await getDatabase().select().from(discoveredJobs).where(eq(discoveredJobs.userId, user))).toHaveLength(110);
  });
  it('disabling or clearing history cancels queued work and fences already claimed work', async () => {
    const user = await account();
    await repo.configure(user, input, before); await repo.schedule(due);
    const job = await claim(user), current = (await repo.active(job, due))!;
    await discovery.clear(user);
    expect(await repo.store(job, current.revision, [posting()], statuses, due)).toBeNull();
    expect(await repo.active(job, due)).toBeNull(); expect(await repo.canNotify(job, current.revision, due)).toBe(false);
    expect(await repo.settings(user)).toMatchObject({ enabled: false, query: '', location: '', lastRun: null, nextRunAt: null });
    await repo.configure(user, input, before); await repo.schedule(due);
    await repo.disable(user, due);
    expect((await scheduled(user)).map(row => row.status).sort()).toEqual(['cancelled', 'running']);
    expect((await discovery.list(user, 0, due)).items).toEqual([]);
  });
  it('fences lease recovery and skips stale occurrences without bulk catch-up', async () => {
    const user = await account(); await repo.configure(user, input, before);
    await repo.schedule(new Date('2031-01-02T16:00:00Z')); expect(await scheduled(user)).toEqual([]);
    expect((await repo.settings(user)).nextRunAt).toEqual(tomorrow);
    await repo.schedule(tomorrow); const job = await claim(user, tomorrow), current = (await repo.active(job, tomorrow))!;
    const expired = new Date(tomorrow.getTime() + 120000); await jobs.recover(expired);
    expect(await repo.store(job, current.revision, [posting()], statuses, expired)).toBeNull();
    expect(await repo.canNotify(job, current.revision, expired)).toBe(false);
  });
  it('serializes manual/scheduled storage at the owner cap', async () => {
    const user = await account();
    await getDatabase().insert(discoveredJobs).values(Array.from({ length: MAX_SAVED_JOBS - 1 }, (_, i) => ({ ...posting(i + 1), userId: user, discoveredAt: due })));
    const rev = await discovery.begin(user, before);
    await repo.configure(user, input, before); await repo.schedule(due); const job = await claim(user), current = (await repo.active(job, due))!;
    const [manual, run] = await Promise.all([discovery.store(user, rev, [posting(600)], due), repo.store(job, current.revision, [posting(601)], statuses, due)]);
    expect(manual.inserted + run!.newCount).toBe(1);
    expect(manual.storageFull || run!.storageFull).toBe(true);
    expect(await getDatabase().select().from(discoveredJobs).where(eq(discoveredJobs.userId, user))).toHaveLength(MAX_SAVED_JOBS);
  });
  it('executes a real persisted search via the claimed worker and avoids repeated notification', async () => {
    const user = await account();
    await repo.configure(user, input, before); await repo.schedule(due); const job = await claim(user);
    const client = new JobSourceClient(), list = vi.spyOn(client, 'list').mockResolvedValue({ source, status: 'available', items: [posting()] });
    const notify = { sendUpdate: vi.fn().mockResolvedValue({ attempted: 1, accepted: 1 }) };
    const service = new MonitoringService(repo, client, notify, () => [source], () => due);
    expect(await service.run(job)).toBe('completed'); expect(await service.run(job)).toBe('failed');
    expect(list).toHaveBeenCalledOnce(); expect(notify.sendUpdate).toHaveBeenCalledExactlyOnceWith(user);
    expect((await discovery.list(user, 0, due)).items).toHaveLength(1);
    await getDatabase().delete(users).where(eq(users.id, user));
    expect(await getDatabase().select().from(jobMonitoring).where(eq(jobMonitoring.userId, user))).toEqual([]);
  });
});

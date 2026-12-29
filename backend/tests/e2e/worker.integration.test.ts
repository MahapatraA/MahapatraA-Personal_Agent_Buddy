import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDatabase, closeDatabase } from '../../src/db/client';
import { backgroundJobs, briefingPreferences, jobMonitoring } from '../../src/db/schema';
import { JobRepository, type DispatchJob } from '../../src/jobs/repository';
import { JobDispatcher } from '../../src/jobs/dispatcher';
import { JobProcessor } from '../../src/jobs/processor';
import { createJobsRuntime, QUEUE_NAME } from '../../src/jobs/runtime';
import { BriefingService } from '../../src/briefings/service';
import { MonitoringService } from '../../src/monitoring/service';
import { createHarness, source, mail } from './harness';

const redisUrl = process.env.TEST_REDIS_URL;
let h: Awaited<ReturnType<typeof createHarness>>;

describe('mobile-authorized automation → scheduler → worker → mobile results', () => {
  beforeEach(async () => {
    vi.stubEnv('JOBS_ENABLED', 'true');
    vi.stubEnv('REDIS_URL', redisUrl ?? 'redis://127.0.0.1:6379');
    vi.stubEnv('JOB_DISCOVERY_SOURCES', JSON.stringify([source]));
    h = await createHarness();
  });
  afterEach(async () => { try { if (h) await h.close(); } finally { vi.unstubAllEnvs(); } });
  afterAll(closeDatabase);

  async function workflow(realRedis: boolean) {
    const a = await h.account(), b = await h.account();
    await a.api.googleComplete(await h.browserProof(await a.api.googleStart('fixture-mail@example.org'), 'google'));
    await a.api.calendarComplete(await h.browserProof(await a.api.calendarStart(), 'calendar'));
    await a.api.registerNotification(randomUUID(), 'fixture-scheduled-device-token', 'android');
    const now = new Date(), due = new Date(now.getTime() + (realRedis ? 20000 : 60000));
    const time = due.toISOString().slice(11, 16), db = getDatabase();
    await a.api.configureBriefing({ enabled: true, time, timezone: 'UTC', push: true, includeGmail: true, includeCalendar: true }, true);
    const settings = await a.api.monitoringSettings();
    await a.api.configureMonitoring({ query: 'Backend', location: 'Remote', time, timezone: 'UTC', push: true, sourceFingerprint: settings.currentSourceFingerprint });
    h.wire.reminderAt = due.toISOString();
    const conversation = await a.api.createConversation('Reminder');
    const reply = await a.api.chat({ conversationId: conversation.id, requestId: randomUUID(), message: 'Schedule fixture reminder', allowActions: true });
    expect(reply.run.status).toBe('completed');
    const approval = (await a.api.listApprovals()).items[0]!;
    expect(approval.kind).toBe('schedule_reminder');
    expect(approval.status).toBe('pending');
    expect(await db.select().from(backgroundJobs).where(eq(backgroundJobs.userId, a.user.id))).toEqual([]);
    expect((await a.api.decideApproval(approval.id, approval.fingerprint, 'approve')).status).toBe('executed');

    // Advance only the next due timestamp; do not insert pre-built jobs or snapshots.
    // This keeps HTTP consent/configuration and scheduler-created durable rows in the path.
    await db.update(briefingPreferences).set({ nextRunAt: due }).where(eq(briefingPreferences.userId, a.user.id));
    await db.update(jobMonitoring).set({ nextRunAt: due }).where(eq(jobMonitoring.userId, a.user.id));
    const clock = () => realRedis ? new Date() : due;
    const repository = new JobRepository();
    const processor = new JobProcessor(repository, async () => undefined, id => h.notifications.sendUpdate(id), clock,
      new BriefingService(undefined, h.google, h.notifications, clock, h.calendar),
      new MonitoringService(undefined, h.board, h.notifications, () => [source], clock));
    const prefix = 'e2e-' + randomUUID().replaceAll('-', '');
    let runtime: ReturnType<typeof createJobsRuntime> | undefined;
    try {
      if (realRedis) {
        runtime = createJobsRuntime({ redisUrl: redisUrl!, prefix }, repository, processor);
        await vi.waitFor(async () => {
          const jobs = await repository.list(a.user.id);
          expect(jobs).toHaveLength(3);
          expect(jobs.every(job => job.status === 'completed')).toBe(true);
        }, { timeout: 40000, interval: 200 });
      } else {
        const messages: DispatchJob[] = [];
        const dispatcher = new JobDispatcher(repository, { enqueue: async message => { messages.push(message); } }, clock);
        await dispatcher.tick();
        expect(messages.length).toBeGreaterThanOrEqual(3);
        for (const message of messages) {
          await processor.process(message);
          await processor.process(message); // duplicate delivery cannot resend push
        }
      }
      const jobs = await repository.list(a.user.id);
      expect(jobs.map(job => job.kind).sort()).toEqual(['briefing', 'job_monitor', 'reminder']);
      expect(jobs.every(job => job.status === 'completed' && job.attempts === 1)).toBe(true);
      expect((await a.api.listBriefings()).items[0]).toMatchObject({
        sourceStatus: 'available', calendarStatus: 'available', emails: [expect.objectContaining({ id: mail.id })],
        events: [expect.objectContaining({ id: 'event1' })]
      });
      expect((await a.api.monitoringSettings()).lastRun).toMatchObject({ newCount: 1, notification: 'accepted' });
      expect((await a.api.discoveredJobs()).items).toHaveLength(1);
      expect((await b.api.listBriefings()).items).toEqual([]);
      expect((await b.api.discoveredJobs()).items).toEqual([]);
      expect(h.wire.pushes).toHaveLength(3);
      const payloads = JSON.stringify(h.wire.pushes);
      for (const data of [mail.subject, mail.text, 'Backend Engineer', 'Synthetic planning']) expect(payloads).not.toContain(data);
      await a.api.clearBriefings();
      await a.api.disableMonitoring();
      expect((await a.api.listBriefings()).items).toEqual([]);
      expect((await a.api.monitoringSettings()).enabled).toBe(false);
    } finally {
      if (runtime) {
        await runtime.close();
        const connection = new IORedis(redisUrl!, { maxRetriesPerRequest: 1 });
        const queue = new Queue(QUEUE_NAME, { prefix, connection });
        try { await queue.obliterate({ force: true }); } finally { await queue.close(); connection.disconnect(); }
      }
      await db.delete(backgroundJobs).where(eq(backgroundJobs.scheduleKey, 'maintenance-' + due.toISOString().slice(0, 10)));
      if (now.toISOString().slice(0, 10) !== due.toISOString().slice(0, 10)) {
        await db.delete(backgroundJobs).where(eq(backgroundJobs.scheduleKey, 'maintenance-' + now.toISOString().slice(0, 10)));
      }
    }
  }

  it('uses durable scheduling and fenced processor with a deterministic dispatch transport', async () => {
    await workflow(false);
  }, 20000);
  it.skipIf(!redisUrl)('uses real Redis/BullMQ transport and all three scheduled workflows', async () => {
    await workflow(true);
  }, 55000);
});

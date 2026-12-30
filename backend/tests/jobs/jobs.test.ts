import { randomUUID } from 'node:crypto';
import { describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';
import { signAccessToken } from '../../src/utils/jwt';
import { jobsConfig } from '../../src/jobs/config';
import { JobRepository, type BackgroundJob } from '../../src/jobs/repository';
import { JobProcessor } from '../../src/jobs/processor';
import { JobDispatcher } from '../../src/jobs/dispatcher';
import { createJobsRouter } from '../../src/routes/jobs.routes';
import express from 'express';
import { errorHandler } from '../../src/middleware/error.middleware';

const now = new Date('2026-01-01T12:00:00Z'), id = randomUUID(), userId = randomUUID();
function record(kind: 'maintenance' | 'reminder'): BackgroundJob {
  return { id, userId: kind === 'reminder' ? userId : null, requestId: null, scheduleKey: null, kind,
    status: 'running', scheduledAt: now, nextAttemptAt: now, attempts: 1, maxAttempts: kind === 'maintenance' ? 3 : 1,
    leaseExpiresAt: new Date(now.getTime() + 120000), errorCode: null, createdAt: now, finishedAt: null };
}
describe('background jobs', () => {
  it('is opt-in; production requires authenticated TLS Redis and valid queue prefix', () => {
    expect(jobsConfig({ REDIS_URL: 'redis://localhost:6379' })).toBeNull();
    expect(jobsConfig({ JOBS_ENABLED: 'true', REDIS_URL: 'redis://localhost:6379' })?.prefix).toBe('buddy');
    expect(() => jobsConfig({ JOBS_ENABLED: 'true', NODE_ENV: 'production', REDIS_URL: 'redis://localhost:6379' })).toThrow();
    expect(() => jobsConfig({ JOBS_ENABLED: 'true', REDIS_URL: 'https://example.org' })).toThrow();
    expect(() => jobsConfig({ JOBS_ENABLED: 'true', REDIS_URL: 'redis://localhost', JOBS_PREFIX: 'bad:x' })).toThrow();
  });
  it('dispatches only identifiers and leaves database jobs eligible if Redis enqueue fails', async () => {
    const job = { id, attempt: 1 };
    const repo = { scheduleMaintenance: vi.fn().mockResolvedValue(undefined), scheduleBriefings: vi.fn().mockResolvedValue(undefined), scheduleMonitoring: vi.fn().mockResolvedValue(undefined), recover: vi.fn().mockResolvedValue(undefined), due: vi.fn().mockResolvedValue([job]) };
    const enqueue = vi.fn().mockRejectedValueOnce(Error('redis down')).mockResolvedValueOnce(undefined);
    const dispatcher = new JobDispatcher(repo, { enqueue }, () => now);
    await expect(dispatcher.tick()).rejects.toThrow();
    await dispatcher.tick();
    expect(enqueue.mock.calls).toEqual([[job], [job]]);
    expect(repo.scheduleMaintenance).toHaveBeenCalledWith(now);
  });
  it('continues through independent housekeeping and enqueue failures without reporting a healthy tick', async () => {
    const a = { id, attempt: 1 }, b = { id: randomUUID(), attempt: 1 };
    const repo = { scheduleMaintenance: vi.fn().mockRejectedValue(Error('maintenance')), scheduleBriefings: vi.fn().mockResolvedValue(undefined),
      scheduleMonitoring: vi.fn().mockResolvedValue(undefined), recover: vi.fn().mockResolvedValue(undefined), due: vi.fn().mockResolvedValue([a, b]) };
    const enqueue = vi.fn().mockRejectedValueOnce(Error('queue')).mockResolvedValueOnce(undefined);
    await expect(new JobDispatcher(repo, { enqueue }, () => now).tick()).rejects.toThrow('scheduler');
    expect(repo.scheduleBriefings).toHaveBeenCalledOnce();
    expect(repo.recover).toHaveBeenCalledOnce();
    expect(enqueue.mock.calls).toEqual([[a], [b]]);
  });
  it('ignores malformed and duplicate delivery; runs only trusted claimed job', async () => {
    const repo = new JobRepository();
    const claim = vi.spyOn(repo, 'claim').mockResolvedValueOnce(record('maintenance')).mockResolvedValue(null);
    const finish = vi.spyOn(repo, 'finish').mockResolvedValue(undefined);
    const maintenance = vi.fn().mockResolvedValue(undefined), notify = vi.fn();
    const processor = new JobProcessor(repo, maintenance, notify, () => now);
    await processor.process({ id, attempt: 1, userId });
    expect(claim).not.toHaveBeenCalled();
    await processor.process({ id, attempt: 1 });
    await processor.process({ id, attempt: 1 });
    expect(maintenance).toHaveBeenCalledOnce();
    expect(notify).not.toHaveBeenCalled();
    expect(finish).toHaveBeenCalledWith(record('maintenance'), 'completed', now);
  });
  it('marks partial or failed pushes unconfirmed and never requests a retry', async () => {
    const repo = new JobRepository();
    vi.spyOn(repo, 'claim').mockResolvedValue(record('reminder'));
    const finish = vi.spyOn(repo, 'finish').mockResolvedValue(undefined);
    const notify = vi.fn().mockResolvedValueOnce({ attempted: 2, accepted: 1 }).mockRejectedValueOnce(Error('network'));
    const processor = new JobProcessor(repo, vi.fn(), notify, () => now);
    await processor.process({ id, attempt: 1 }); await processor.process({ id, attempt: 1 });
    expect(notify).toHaveBeenCalledWith(userId, new Date(now.getTime() + 86400000), id);
    expect(finish).toHaveBeenCalledTimes(2);
    expect(finish).toHaveBeenLastCalledWith(record('reminder'), 'delivery_unconfirmed', now);
  });
  it('dispatches a durable retry to the original reservation only, never regenerates a reminder or briefing',async()=>{
    const repo=new JobRepository(),deliveryId=randomUUID();
    const job:BackgroundJob={...record('maintenance'),kind:'notification_retry',scheduleKey:'notification-retry:'+deliveryId+':2'};
    vi.spyOn(repo,'claim').mockResolvedValueOnce(job).mockResolvedValueOnce(null);
    const finish=vi.spyOn(repo,'finish').mockResolvedValue(undefined);
    const retry=vi.fn().mockResolvedValue('completed'),notify=vi.fn(),maintenance=vi.fn();
    const processor=new JobProcessor(repo,maintenance,notify,()=>now,undefined,undefined,retry);
    await processor.process({id,attempt:1});await processor.process({id,attempt:1});
    expect(retry).toHaveBeenCalledExactlyOnceWith(deliveryId,2);
    expect(notify).not.toHaveBeenCalled();expect(maintenance).not.toHaveBeenCalled();
    expect(finish).toHaveBeenCalledExactlyOnceWith(job,'completed',now);
  });
  it('requires authentication, explicit consent and only scheduled reminder inputs', async () => {
    const repo = new JobRepository(), create = vi.spyOn(repo, 'createReminder').mockResolvedValue({ id, requestId: randomUUID(), kind: 'reminder', status: 'queued', scheduledAt: now, nextAttemptAt: now, attempts: 0, errorCode: null, createdAt: now, finishedAt: null });
    const app = express(); app.use(express.json()); app.use('/jobs', createJobsRouter(repo, () => true)); app.use(errorHandler);
    const body = { requestId: randomUUID(), scheduledAt: now.toISOString(), consent: true };
    const auth = 'Bearer ' + signAccessToken(userId, randomUUID());
    expect((await request(app).post('/jobs').send(body)).status).toBe(401);
    expect((await request(app).post('/jobs').set('Authorization', auth).send({ ...body, consent: false })).status).toBe(400);
    expect((await request(app).post('/jobs').set('Authorization', auth).send({ ...body, kind: 'maintenance' })).status).toBe(400);
    expect((await request(app).post('/jobs').set('Authorization', auth).send(body)).status).toBe(202);
    expect(create).toHaveBeenCalledWith(userId, body.requestId, now);
    expect((await request(createApp()).get('/api/jobs/status').set('Authorization', auth)).body).toEqual({ enabled: false });
  });
});

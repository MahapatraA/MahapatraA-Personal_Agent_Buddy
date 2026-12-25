import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { MonitoringRepository } from '../../src/monitoring/repository';
import { MonitoringService } from '../../src/monitoring/service';
import { sourceFingerprint, type MonitorSummary } from '../../src/monitoring/types';
import { JobSourceClient, type Source, type Posting } from '../../src/discovery/source';
import { createMonitoringRouter } from '../../src/routes/monitoring.routes';
import { errorHandler } from '../../src/middleware/error.middleware';
import { signAccessToken } from '../../src/utils/jwt';
import { JobProcessor } from '../../src/jobs/processor';
import { JobRepository, type BackgroundJob } from '../../src/jobs/repository';

const source: Source = { provider: 'greenhouse', board: 'example', company: 'Example' };
const other: Source = { provider: 'lever', board: 'other', company: 'Other' };
const fingerprint = sourceFingerprint([source, other]), now = new Date('2031-01-02T08:00:00Z'), userId = randomUUID(), revision = randomUUID();
const input = { query: 'backend', location: 'remote', time: '08:00', timezone: 'UTC', push: true, sourceFingerprint: fingerprint };
const posting: Posting = { ...source, key: 'greenhouse:example:123', title: 'Backend Engineer', location: 'Remote', url: 'https://job-boards.greenhouse.io/example/jobs/123', observedAt: now };
const job: BackgroundJob = { id: randomUUID(), userId, requestId: null, scheduleKey: 'test', kind: 'job_monitor', status: 'running', scheduledAt: now, nextAttemptAt: now,
  attempts: 1, maxAttempts: 1, leaseExpiresAt: new Date(now.getTime() + 120000), errorCode: null, createdAt: now, finishedAt: null };
const summary: MonitorSummary = { scheduledAt: now.toISOString(), completedAt: now.toISOString(), sources: [{ ...source, status: 'available' }, { ...other, status: 'unavailable' }],
  newCount: 1, truncated: false, storageFull: false, notification: 'unconfirmed' };
function fixture() {
  const repo = new MonitoringRepository(), client = new JobSourceClient();
  const active = vi.spyOn(repo, 'active').mockResolvedValue({ ...input, revision });
  const store = vi.spyOn(repo, 'store').mockResolvedValue(summary);
  const canNotify = vi.spyOn(repo, 'canNotify').mockResolvedValue(true);
  const confirm = vi.spyOn(repo, 'confirmNotification').mockResolvedValue(true);
  const list = vi.spyOn(client, 'list').mockImplementation(async s => s.provider === 'greenhouse' ? { source: s, status: 'available', items: [posting, { ...posting, key: 'x', title: 'Sales' }] } : { source: s, status: 'unavailable', items: [] });
  const sendUpdate = vi.fn().mockResolvedValue({ attempted: 1, accepted: 1 });
  const service = new MonitoringService(repo, client, { sendUpdate }, () => [source, other], () => now);
  return { repo, active, store, list, canNotify, confirm, sendUpdate, service, client };
}
describe('automated job monitoring', () => {
  it('uses a stable fingerprint for the exact consented source set', () => {
    expect(sourceFingerprint([other, source])).toBe(fingerprint);
    expect(sourceFingerprint([source])).not.toBe(fingerprint);
    expect(sourceFingerprint([{ ...source, company: 'Changed' }, other])).not.toBe(fingerprint);
  });
  it('filters locally, saves once, and sends a generic push only after confirmed persistence', async () => {
    const f = fixture();
    expect(await f.service.run(job)).toBe('completed');
    expect(f.list).toHaveBeenCalledTimes(2); expect(f.list).toHaveBeenCalledWith(source);
    expect(f.store).toHaveBeenCalledExactlyOnceWith(job, revision, [posting], summary.sources, now);
    expect(f.sendUpdate).toHaveBeenCalledExactlyOnceWith(userId);
    expect(f.confirm).toHaveBeenCalledExactlyOnceWith(job, revision, now);
  });
  it('does not fetch on stale consent, revoked settings, or late jobs', async () => {
    const f = fixture();
    const changed = new MonitoringService(f.repo, f.client, { sendUpdate: f.sendUpdate }, () => [source], () => now);
    expect(await changed.run(job)).toBe('failed'); expect(f.list).not.toHaveBeenCalled();
    f.active.mockResolvedValue(null);
    expect(await f.service.run(job)).toBe('failed'); expect(f.list).not.toHaveBeenCalled();
    expect(await f.service.run({ ...job, scheduledAt: new Date(now.getTime() - 6 * 3600000) })).toBe('failed');
    expect(f.store).not.toHaveBeenCalled();
  });
  it('does not push on deletion/revision fence or zero new postings, reports unavailable sources', async () => {
    const f = fixture(); f.store.mockResolvedValueOnce(null);
    expect(await f.service.run(job)).toBe('failed'); expect(f.sendUpdate).not.toHaveBeenCalled();
    f.store.mockResolvedValueOnce({ ...summary, newCount: 0, notification: 'no_new_jobs' });
    expect(await f.service.run(job)).toBe('completed'); expect(f.sendUpdate).not.toHaveBeenCalled();
    f.list.mockImplementation(async source => ({ source, status: 'unavailable', items: [] }));
    f.store.mockResolvedValueOnce({ ...summary, sources: [{ ...source, status: 'unavailable' }], newCount: 0, notification: 'no_new_jobs' });
    expect(await f.service.run(job)).toBe('failed'); expect(f.sendUpdate).not.toHaveBeenCalled();
  });
  it('does not notify after consent withdrawal and never retries ambiguous FCM', async () => {
    const f = fixture();
    f.canNotify.mockResolvedValueOnce(false);
    expect(await f.service.run(job)).toBe('delivery_unconfirmed'); expect(f.sendUpdate).not.toHaveBeenCalled();
    f.sendUpdate.mockResolvedValueOnce({ attempted: 2, accepted: 1 });
    expect(await f.service.run(job)).toBe('delivery_unconfirmed'); expect(f.sendUpdate).toHaveBeenCalledOnce(); expect(f.confirm).not.toHaveBeenCalled();
  });
  it('routes claimed monitor work through the monitor service, not reminder delivery', async () => {
    const f = fixture(), jobs = new JobRepository();
    vi.spyOn(jobs, 'claim').mockResolvedValueOnce(job).mockResolvedValue(null);
    const finish = vi.spyOn(jobs, 'finish').mockResolvedValue(undefined), reminder = vi.fn();
    const processor = new JobProcessor(jobs, vi.fn(), reminder, () => now, undefined, f.service);
    await processor.process({ id: job.id, attempt: 1 }); await processor.process({ id: job.id, attempt: 1 });
    expect(f.sendUpdate).toHaveBeenCalledOnce(); expect(reminder).not.toHaveBeenCalled();
    expect(finish).toHaveBeenCalledExactlyOnceWith(job, 'completed', now);
  });
  it('requires authentication and explicit consent matching current board set; disable always available', async () => {
    const repo = new MonitoringRepository();
    const saved = { ...input, enabled: true, nextRunAt: now, lastRun: null };
    const configure = vi.spyOn(repo, 'configure').mockResolvedValue(saved);
    const get = vi.spyOn(repo, 'settings').mockResolvedValue(saved);
    const disable = vi.spyOn(repo, 'disable').mockResolvedValue(undefined);
    const enabled = vi.fn(() => true), config = vi.fn(() => [source, other]);
    const app = express(); app.use(express.json()); app.use('/monitor', createMonitoringRouter(repo, enabled, config)); app.use(errorHandler);
    const auth = 'Bearer ' + signAccessToken(userId, randomUUID());
    expect((await request(app).put('/monitor/settings').send({ ...input, consent: true })).status).toBe(401);
    expect((await request(app).put('/monitor/settings').set('Authorization', auth).send({ ...input, consent: false })).status).toBe(400);
    expect((await request(app).put('/monitor/settings').set('Authorization', auth).send({ ...input, consent: true, userId: randomUUID() })).status).toBe(400);
    expect((await request(app).put('/monitor/settings').set('Authorization', auth).send({ ...input, consent: true, sourceFingerprint: '0'.repeat(64) })).status).toBe(409);
    const response = await request(app).put('/monitor/settings').set('Authorization', auth).send({ ...input, consent: true });
    expect(response.status).toBe(200); expect(response.headers['cache-control']).toBe('no-store');
    expect(configure).toHaveBeenCalledExactlyOnceWith(userId, input);
    config.mockReturnValue([source]); expect((await request(app).get('/monitor/settings').set('Authorization', auth)).body.needsConsent).toBe(true);
    expect(get).toHaveBeenCalledWith(userId);
    enabled.mockReturnValue(false); expect((await request(app).delete('/monitor/settings').set('Authorization', auth)).status).toBe(204);
    expect(disable).toHaveBeenCalledExactlyOnceWith(userId);
  });
});

import { get } from 'node:http';
import { once } from 'node:events';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { describe, it, expect, vi } from 'vitest';
import { observabilityConfig } from '../../src/observability/config';
import { Telemetry, requestContext, telemetry } from '../../src/observability/telemetry';
import { metricsHandler, observeRequests, routeGroup } from '../../src/observability/http';
import { errorHandler } from '../../src/middleware/error.middleware';
import { notFoundHandler } from '../../src/middleware/notFound.middleware';
import { createApp } from '../../src/app';
import { JobProcessor } from '../../src/jobs/processor';
import { JobRepository, type BackgroundJob } from '../../src/jobs/repository';

const token = 'test_metrics_token_only_01234567890';
const privateValue = 'private-data\nBearer secret=123';
function fixture() {
  const logs: string[] = [];
  const observer = new Telemetry('info', line => logs.push(line));
  return { logs, observer };
}

describe('observability', () => {
  it('defaults metrics off and rejects invalid configuration without echoing it', () => {
    expect(observabilityConfig({ NODE_ENV: 'test' })).toEqual({ level: 'off', metricsToken: undefined, workerMetricsPort: undefined });
    expect(observabilityConfig({ METRICS_TOKEN: token, WORKER_METRICS_PORT: '9101' }).workerMetricsPort).toBe(9101);
    expect(() => observabilityConfig({ LOG_LEVEL: privateValue })).toThrow('Invalid LOG_LEVEL.');
    expect(() => observabilityConfig({ METRICS_TOKEN: privateValue })).toThrow('Invalid METRICS_TOKEN.');
    expect(() => observabilityConfig({ WORKER_METRICS_PORT: '9101' })).toThrow();
    expect(() => observabilityConfig({ METRICS_TOKEN: token, WORKER_METRICS_PORT: '65536' })).toThrow();
  });
  it('only permits bounded series and safe structured metadata', () => {
    const { observer, logs } = fixture(), id = randomUUID();
    requestContext.run(id, () => {
      observer.record('agent_run', 'chat', 'failed', { runId: id, code: privateValue, providerCalls: 2, duration: 0.1, ...{ body: privateValue } });
      for (let i = 0; i < 100; i++) observer.record('agent_tool', privateValue + i, 'rejected', { runId: privateValue }, true);
      observer.record('http_request', privateValue, 'ok');
    });
    const log = JSON.parse(logs[0]!);
    expect(log).toMatchObject({ event: 'agent_run', requestId: id, runId: id, durationMs: 100, providerCalls: 2 });
    expect(log).not.toHaveProperty('code');
    expect(logs.join('')).not.toContain('private-data');
    const metrics = observer.render();
    expect(metrics).not.toContain(id);
    expect(metrics).not.toContain('private-data');
    expect(metrics).toContain('buddy_events_total{event="agent_tool",group="unknown",outcome="rejected"} 100');
    expect(metrics).toContain('buddy_event_duration_seconds_bucket{event="agent_run",group="chat",outcome="failed",le="0.1"} 1');
    expect(metrics).toContain('buddy_event_duration_seconds_bucket{event="agent_run",group="chat",outcome="failed",le="0.025"} 0');
  });
  it('counts even if logging is disabled or sink throws; timestamps successful dispatch only', () => {
    const observer = new Telemetry('info', () => { throw Error(privateValue); });
    expect(() => observer.record('dispatch_tick', 'scheduler', 'failed')).not.toThrow();
    expect(observer.render()).toContain('buddy_last_dispatch_success_timestamp_seconds 0');
    observer.record('dispatch_tick', 'scheduler', 'ok', {}, true);
    expect(observer.render()).toMatch(/buddy_last_dispatch_success_timestamp_seconds [1-9]/);
    const sink = vi.fn(), disabled = new Telemetry('off', sink);
    disabled.record('service_event', 'api', 'fatal');
    expect(sink).not.toHaveBeenCalled();
    expect(disabled.render()).toContain('buddy_events_total{event="service_event",group="api",outcome="fatal"} 1');
  });
  it('correlates requests with new server IDs and counts HTTP failures without private inputs', async () => {
    const { observer, logs } = fixture();
    const app = express();
    app.use(observeRequests(observer));
    app.use(express.json());
    app.post('/api/chat', async (_req, _res) => { throw Error(privateValue); });
    app.use(notFoundHandler); app.use(errorHandler);
    const a = await request(app).post('/api/chat?token=private-data').set('X-Request-ID', 'private-data').set('Authorization', 'Bearer private-data').send({ msg: privateValue });
    const b = await request(app).get('/api/private-data?token=private-data');
    expect(a.status).toBe(500);
    expect(b.status).toBe(404);
    expect(a.headers['x-request-id']).toMatch(/^[a-f0-9-]{36}$/);
    expect(a.body.error.requestId).toBe(a.headers['x-request-id']);
    expect(b.body.error.message).toBe('Route not found.');
    expect(b.headers['x-request-id']).not.toBe(a.headers['x-request-id']);
    expect(logs.map(line => JSON.parse(line))).toEqual(expect.arrayContaining([
      expect.objectContaining({ requestId: a.headers['x-request-id'], group: 'chat', outcome: '5xx' }),
      expect.objectContaining({ requestId: b.headers['x-request-id'], group: 'other', outcome: '4xx' })
    ]));
    expect(logs.join('')).not.toContain('private-data');
    expect(observer.render()).not.toContain('private-data');
  });
  it('records a disconnected streaming response once as aborted', async () => {
    const { observer, logs } = fixture();
    const app = express();
    app.use(observeRequests(observer));
    let markClosed!: () => void;
    const closed = new Promise<void>(resolve => { markClosed = resolve; });
    app.get('/api/chat', (_req, res) => {
      res.on('close', markClosed);
      res.write('partial response');
    });
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw Error('Missing address');
      await new Promise<void>((resolve, reject) => {
        const req = get({ host: '127.0.0.1', port: address.port, path: '/api/chat' }, res => {
          res.once('data', () => { res.destroy(); resolve(); });
          res.on('error', reject);
        });
        req.on('error', reject);
      });
      await closed;
      expect(logs.map(line => JSON.parse(line))).toEqual([expect.objectContaining({ group: 'chat', outcome: 'aborted' })]);
      expect(observer.render()).toContain('buddy_events_total{event="http_request",group="chat",outcome="aborted"} 1');
      expect(logs.join('')).not.toContain('partial response');
    } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  });

  it('classifies only fixed route groups including prototype-like paths', () => {
    expect(routeGroup('/api/integrations/google/callback')).toBe('google');
    expect(routeGroup('/api/auth/login')).toBe('auth');
    expect(routeGroup('/api/constructor')).toBe('other');
    expect(routeGroup('/api/__proto__')).toBe('other');
    expect(routeGroup('/api/conversations/private-data')).toBe('conversations');
  });
  it('requires the dedicated bearer token, never a query token, and disables caching', async () => {
    const { observer } = fixture();
    observer.record('http_request', 'auth', '2xx', { duration: 0.1 });
    const app = express();
    app.all('/internal/metrics', metricsHandler(token, observer));
    app.all('/disabled', metricsHandler(undefined, observer));
    for (const res of [
      await request(app).get('/internal/metrics'),
      await request(app).get('/internal/metrics?token=' + token),
      await request(app).get('/internal/metrics').set('Authorization', 'Bearer wrong'),
      await request(app).post('/internal/metrics').set('Authorization', 'Bearer ' + token),
      await request(app).get('/disabled').set('Authorization', 'Bearer ' + token),
      await request(createApp()).get('/internal/metrics')
    ]) {
      expect(res.status).toBe(404);
      expect(res.text).toBe('');
    }
    const ok = await request(app).get('/internal/metrics').set('Authorization', 'Bearer ' + token);
    expect(ok.status).toBe(200);
    expect(ok.headers['cache-control']).toBe('no-store');
    expect(ok.headers['content-type']).toContain('text/plain');
    expect(ok.text).toContain('buddy_events_total{event="http_request",group="auth",outcome="2xx"} 1');
    expect(ok.text).not.toContain(token);
    vi.stubEnv('METRICS_TOKEN', token);
    try {
      const actual = createApp();
      expect((await request(actual).get('/internal/metrics').set('Authorization', 'Bearer ' + token)).status).toBe(200);
    } finally { vi.unstubAllEnvs(); }
  });
  it('records claimed job outcomes but not stale or malformed queue messages', async () => {
    const repo = new JobRepository(), now = new Date(), jobId = randomUUID();
    const job: BackgroundJob = { id: jobId, kind: 'reminder', userId: randomUUID(), requestId: null, scheduleKey: null, status: 'running', scheduledAt: now, nextAttemptAt: now, attempts: 1, maxAttempts: 1, leaseExpiresAt: now, errorCode: null, createdAt: now, finishedAt: null };
    vi.spyOn(repo, 'claim').mockResolvedValueOnce(job).mockResolvedValueOnce(null).mockResolvedValueOnce(job);
    vi.spyOn(repo, 'finish').mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error(privateValue));
    const record = vi.spyOn(telemetry, 'record');
    try {
      const processor = new JobProcessor(repo, vi.fn(), async () => { throw Error(privateValue); }, () => now);
      await processor.process({ id: jobId, attempt: 1, extra: privateValue });
      await processor.process({ id: jobId, attempt: 1 });
      await processor.process({ id: jobId, attempt: 1 });
      await expect(processor.process({ id: jobId, attempt: 1 })).rejects.toThrow();
      expect(record).toHaveBeenCalledTimes(2);
      expect(record).toHaveBeenCalledWith('job_attempt', 'reminder', 'unconfirmed', expect.objectContaining({ jobId }));
      expect(record).toHaveBeenCalledWith('job_attempt', 'reminder', 'persistence_failed', expect.objectContaining({ jobId }));
      expect(JSON.stringify(record.mock.calls)).not.toContain('private-data');
    } finally { record.mockRestore(); }
  });
});

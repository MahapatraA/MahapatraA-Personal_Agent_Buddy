import express from 'express';
import request from 'supertest';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app';
import { loadEnv } from '../../src/config/env';
import { boundedWork, limitOpenRequests } from '../../src/middleware/security.middleware';
import { errorHandler } from '../../src/middleware/error.middleware';

describe('M20 security controls', () => {
  it('sets no-store and security headers on public, private and error responses', async () => {
    const app = createApp();
    for (const r of [
      await request(app).get('/api/health'),
      await request(app).get('/api/auth/me'),
      await request(app).get('/api/unknown'),
      await request(app).post('/api/auth/login').send({})
    ]) {
      expect(r.headers['cache-control']).toBe('no-store');
      expect(r.headers['x-content-type-options']).toBe('nosniff');
      expect(r.headers['x-frame-options']).toBe('DENY');
      expect(r.headers['referrer-policy']).toBe('no-referrer');
      expect(r.headers['content-security-policy']).toContain("frame-ancestors 'none'");
      expect(r.headers.etag).toBeUndefined();
      expect(r.headers['x-powered-by']).toBeUndefined();
    }
  });
  it('rejects compressed, oversized and malformed bodies without echoing raw input', async () => {
    const app = createApp();
    const malformed = await request(app).post('/api/auth/login').set('Content-Type', 'application/json').send('{"password":"private-input",bad}');
    expect(malformed.status).toBe(400);
    expect(malformed.text).not.toContain('private-input');
    expect(malformed.body.error.stack).toBeUndefined();
    const compressed = await request(app).post('/api/auth/login').set('Content-Type', 'application/json').set('Content-Encoding', 'gzip').send(gzipSync(Buffer.from('{}')));
    expect(compressed.status).toBe(415);
    const oversized = await request(app).post('/api/auth/login').send({ password: 'a'.repeat(33000) });
    expect(oversized.status).toBe(413);
  });
  it('rejects saturation and releases work on rejection or success', async () => {
    const run = boundedWork(1);
    let resolve!: () => void;
    const first = run(() => new Promise<void>(r => { resolve = r; }));
    await expect(run(async () => 2)).rejects.toMatchObject({ status: 503 });
    resolve(); await first;
    await expect(run(async () => { throw Error('private'); })).rejects.toThrow();
    expect(await run(async () => 3)).toBe(3);
  });
  it('caps open requests and releases the slot on completion', async () => {
    const app = express();
    app.use(limitOpenRequests(1));
    let enter!: () => void, release!: () => void;
    const started = new Promise<void>(r => { enter = r; }), gate = new Promise<void>(r => { release = r; });
    app.get('/slow', async (_req, res) => { enter(); await gate; res.end(); });
    app.get('/fast', (_req, res) => { res.end(); });
    app.use(errorHandler);
    const first = request(app).get('/slow').then(r => r);
    await started;
    try { expect((await request(app).get('/fast')).status).toBe(503); } finally { release(); }
    expect((await first).status).toBe(200);
    expect((await request(app).get('/fast')).status).toBe(200);
  });
  it('requires secure production configuration and independent keys', () => {
    const prod = { NODE_ENV: 'production', JWT_SECRET: 'test-production-secret-value-' + 'a'.repeat(32) };
    expect(() => loadEnv({ ...prod, DATABASE_URL: 'postgresql://server/db' })).toThrow(/TLS/);
    expect(() => loadEnv({ ...prod, DATABASE_URL: 'postgresql://localhost/db?host=server' })).toThrow(/TLS/);
    expect(() => loadEnv({ ...prod, DATABASE_URL: 'postgresql://server/db?sslmode=verify-full&sslmode=disable' })).toThrow(/TLS/);
    expect(() => loadEnv({ ...prod, DATABASE_URL: 'postgresql://server/db?sslmode=verify-full', NODE_TLS_REJECT_UNAUTHORIZED: '0' })).toThrow(/TLS/);
    expect(() => loadEnv({ ...prod, DATABASE_URL: 'postgresql://localhost/db', METRICS_TOKEN: prod.JWT_SECRET })).toThrow(/independent/);
    expect(() => loadEnv({ ...prod, DATABASE_URL: 'postgresql://localhost/db', GOOGLE_TOKEN_KEY: 'a'.repeat(64), FCM_TOKEN_KEY: 'A'.repeat(64) })).toThrow(/independent/);
    expect(loadEnv({ ...prod, DATABASE_URL: 'postgresql://server/db?sslmode=verify-full' }).isProduction).toBe(true);
    expect(() => loadEnv({ NODE_ENV: 'prod' })).toThrow(/NODE_ENV/);
  });
});
